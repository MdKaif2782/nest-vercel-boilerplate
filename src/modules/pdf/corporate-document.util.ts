/// <reference lib="es2022.intl" />

import { join } from "node:path"
import PDFDocument from "pdfkit"
import { addLetterhead } from "./letterhead.util"

type Field = [label: string, value: string | null | undefined]

interface Column {
  label: string
  share: number
  align?: "right"
}

export interface CorporateDocument {
  title: string
  number: string
  details: Field[]
  columns: Column[]
  rows: string[][]
  summary: Field[]
  signatures: string[]
}

const margin = 46
const headingColor = "#183451"
const textColor = "#1C2530"
const cellPadding = 6
const fontSize = 9
const lineHeight = 12
const bengali = /\p{Script=Bengali}/u
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })

function contentFont(text: string) {
  return bengali.test(text) ? "NotoSansBengali" : "Helvetica"
}

export function renderCorporateDocument(document: CorporateDocument): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      margin,
      size: "A4",
      bufferPages: true,
      info: { Title: `${document.title} ${document.number}` }
    })
    doc.registerFont("NotoSansBengali", join(process.cwd(), "assets/fonts/NotoSansBengali.ttf"))
    const chunks: Buffer[] = []
    doc.on("data", (chunk) => chunks.push(chunk))
    doc.on("error", reject)
    doc.on("end", () => resolve(Buffer.concat(chunks)))

    const width = doc.page.width - margin * 2
    const bottom = doc.page.height - margin
    const columns = document.columns.map((column, index) => ({
      ...column,
      width: width * column.share,
      x: margin + width * document.columns.slice(0, index).reduce((sum, item) => sum + item.share, 0)
    }))

    const newPage = () => {
      doc.addPage()
      doc.font("Helvetica-Bold").fontSize(12).fillColor(headingColor).text(`${document.title} ${document.number}`, margin, margin)
      doc.moveDown()
    }

    const drawFields = (fields: Field[]) => {
      for (const [label, value] of fields) {
        if (!value) continue
        const text = `${label}: ${value}`
        const font = contentFont(text)
        doc.font(font).fontSize(10).fillColor(textColor)
        const height = doc.heightOfString(text, { width }) + 3
        if (doc.y + height > bottom && height < bottom - margin - 35) {
          newPage()
          doc.font(font).fontSize(10).fillColor(textColor)
        }
        doc.text(text, margin, doc.y, { width, paragraphGap: 3 })
      }
    }

    const drawCells = (cells: string[][], y: number) => {
      cells.forEach((lines, index) => {
        const column = columns[index]
        for (const [line, text] of lines.entries()) {
          const x = column.align === "right" ? column.x + column.width - cellPadding - doc.widthOfString(text) : column.x + cellPadding
          doc.text(text, x, y + cellPadding + line * lineHeight, { lineBreak: false })
        }
      })
    }

    const drawHeader = () => {
      const y = doc.y
      doc.rect(margin, y, width, 24).fill(headingColor)
      doc.font("Helvetica-Bold").fontSize(fontSize).fillColor("#FFFFFF")
      drawCells(
        columns.map((column) => [column.label]),
        y
      )
      doc.y = y + 24
    }

    addLetterhead({ doc, title: document.title.toUpperCase(), includeDate: false })
    doc.font("Helvetica-Bold").fontSize(12).fillColor(headingColor).text(document.number)
    doc.moveDown(0.3)
    drawFields(document.details)
    doc.moveDown()

    if (doc.y + 48 > bottom) newPage()
    drawHeader()

    for (const [index, row] of document.rows.entries()) {
      const font = contentFont(row.join(" "))
      doc.font(font).fontSize(fontSize)
      const cells = row.map((value, column) => wrapText(doc, value, columns[column].width - cellPadding * 2))
      const count = Math.max(...cells.map((lines) => lines.length))
      let start = 0

      while (start < count) {
        let available = Math.floor((bottom - doc.y - cellPadding * 2) / lineHeight)
        if (available < 1 || (start === 0 && available < count && count < 50)) {
          newPage()
          drawHeader()
          available = Math.floor((bottom - doc.y - cellPadding * 2) / lineHeight)
        }
        const length = Math.min(available, count - start)
        const height = length * lineHeight + cellPadding * 2
        const y = doc.y
        doc.rect(margin, y, width, height).fill(index % 2 ? "#F2F5F9" : "#FFFFFF")
        doc.font(font).fontSize(fontSize).fillColor(textColor)
        drawCells(
          cells.map((lines) => lines.slice(start, start + length)),
          y
        )
        doc.y = y + height
        start += length
      }
    }

    doc.moveDown()
    drawFields(document.summary)
    if (doc.y + 75 > bottom) newPage()
    const signatureWidth = width / document.signatures.length
    const y = doc.y + 38
    doc.font("Helvetica").fontSize(fontSize).fillColor(textColor)
    document.signatures.forEach((label, index) => {
      const x = margin + index * signatureWidth + 12
      doc
        .moveTo(x, y)
        .lineTo(x + signatureWidth - 24, y)
        .stroke(headingColor)
      doc.text(label, x, y + 8, { width: signatureWidth - 24, align: "center" })
    })

    const pages = doc.bufferedPageRange().count
    for (let index = 0; index < pages; index++) {
      doc.switchToPage(index)
      doc
        .font("Helvetica")
        .fontSize(8)
        .fillColor("#495563")
        .text(`Page ${index + 1} of ${pages}`, margin, bottom + 12, { lineBreak: false })
    }

    doc.end()
  })
}

function wrapText(doc: PDFKit.PDFDocument, value: string, width: number) {
  const lines: string[] = []
  let line = ""
  for (const word of value.trim().split(/\s+/u)) {
    const candidate = line ? `${line} ${word}` : word
    if (doc.widthOfString(candidate) <= width) {
      line = candidate
      continue
    }
    if (line) lines.push(line)
    line = ""
    for (const { segment: character } of graphemes.segment(word)) {
      if (line && doc.widthOfString(line + character) > width) {
        lines.push(line)
        line = ""
      }
      line += character
    }
  }
  lines.push(line)
  return lines
}
