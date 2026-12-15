// src/pdf/pdf.service.ts
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import * as fs from 'fs-extra';
import * as path from 'path';
import * as tmp from 'tmp-promise';
import { Prisma, Quotation } from '@prisma/client';
import { DatabaseService } from '../database/database.service';
import { currencyAmount } from '../database/document-utils';
import { CorporateDocument, renderCorporateDocument } from './corporate-document.util';
import { formatCurrency, formatDate } from './letterhead.util';

// Interface for full quotation data with relations
export interface QuotationWithItems extends Quotation {
  items: Array<{
    id: string;
    quantity: number;
    mrp: number;
    unitPrice: number;
    packagePrice: number;
    taxPercentage: number;
    totalPrice: number;
    inventory: {
      id: string;
      productCode: string;
      productName: string;
      description?: string;
      imageUrl?: string;
    };
  }>;
}
@Injectable()
export class PdfService {
  private readonly logger = new Logger(PdfService.name);
  
  constructor(private readonly prisma: DatabaseService) {}

  /**
   * Generate PDF for a quotation using XeLaTeX
   */
  async generateQuotationPdf(quotationId: string): Promise<Buffer> {
    // Fetch complete quotation data with items and inventory
    const quotation = await this.prisma.quotation.findUnique({
      where: { id: quotationId },
      include: {
        items: {
          include: {
            inventory: {
              select: {
                id: true,
                productCode: true,
                productName: true,
                description: true,
                imageUrl: true,
              },
            },
          },
        },
      },
    });

    if (!quotation) {
      throw new Error(`Quotation with ID ${quotationId} not found`);
    }

    // Create temporary directory
    const tmpDir = await tmp.dir({ unsafeCleanup: true });
    
    try {
      // Create LaTeX content
      const latexContent = this.generateLatexQuotationTemplate(quotation);
      console.log(latexContent)
      const texFilePath = path.join(tmpDir.path, 'quotation.tex');
      
      // Write LaTeX file
      await fs.writeFile(texFilePath, latexContent, 'utf8');
      
      // Copy assets if they exist
      await this.copyAssets(tmpDir.path);
      
      // Compile LaTeX to PDF using XeLaTeX
      const pdfBuffer = await this.compileLatex(texFilePath, tmpDir.path);
      
      return pdfBuffer;
    } catch (error) {
      this.logger.error('PDF generation failed:', error);
      throw error;
    } finally {
      // Clean up temporary directory
      await tmpDir.cleanup();
    }
  }

  /**
   * Generate LaTeX template with quotation data
   */
private generateLatexQuotationTemplate(quotation: QuotationWithItems): string {
    // Helper function to escape LaTeX special characters
    const escapeLatex = (text: string): string => {
        if (!text) return '';
        return text
            .replace(/\\/g, '\\textbackslash{}')
            .replace(/#/g, '\\#')
            .replace(/\$/g, '\\$')
            .replace(/%/g, '\\%')
            .replace(/&/g, '\\&')
            .replace(/_/g, '\\_')
            .replace(/{/g, '\\{')
            .replace(/}/g, '\\}')
            .replace(/~/g, '\\textasciitilde{}')
            .replace(/\^/g, '\\textasciicircum{}')
            .replace(/</g, '\\textless{}')
            .replace(/>/g, '\\textgreater{}')
            .replace(/\n/g, ' ');
    };

    // Format currency
    const formatCurrency = (amount: number): string => {
        return new Intl.NumberFormat('en-IN', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
        }).format(amount);
    };

    // Truncate product code
    const truncateProductCode = (code: string, maxLength: number = 20): string => {
        if (!code || code.length <= maxLength) return code;
        const firstPart = code.substring(0, 8);
        const lastPart = code.substring(code.length - 3);
        return `${firstPart}…${lastPart}`;
    };

    // Generate items table rows
    let itemsTableRows = '';
    let rowCounter = 1;
    let subTotal = 0;

    quotation.items.forEach((item) => {
        const amount = item.quantity * item.unitPrice;
        subTotal += amount;

        // Escape all text values
        const productCode = escapeLatex(truncateProductCode(item.inventory.productCode || 'N/A'));
        const productName = escapeLatex(item.inventory.productName);
        const description = escapeLatex(item.inventory.description || '');
        
        itemsTableRows += `
${rowCounter} & ${productCode} & ${productName} & ${description} & ${item.quantity} & Pcs & ${formatCurrency(item.unitPrice)} & ${formatCurrency(amount)} \\\\
\\hline`;
        rowCounter++;
    });

    // Calculate totals
    const taxAmount = quotation.taxAmount || 0;
    const totalAmount = quotation.totalAmount || subTotal + taxAmount;

    // Generate money in words
    const moneyInWords = this.numberToWords(totalAmount);

    // Format valid until date
    const validUntil = quotation.validUntil
        ? new Date(quotation.validUntil).toLocaleDateString('en-GB', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
        })
        : new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toLocaleDateString('en-GB', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
        });
    
    const bodyContent =
        quotation.body?.replace(/\n\n+/g, '\\\\[5pt] ').trim() ||
        `We are pleased to submit a quotation for the goods mentioned above. We enclosed descriptions, quantity, unit price, and delivery date of said product. \\\\[5pt] We hope you will find the quotation reasonable and issue us a work order. \\\\[5pt] Please contact us for any clarification.`;

    // Generate delivery terms
    const deliveryDays = quotation.deliveryDays || 7;
    const deliveryTerms = escapeLatex(
        quotation.deliveryTerms || `Delivery: Within ${deliveryDays} days`
    );

    // LaTeX template
    return `\\documentclass[10pt]{article}
\\usepackage[a4paper, margin=0.75in]{geometry}
\\usepackage{graphicx}
\\usepackage{array}
\\usepackage{longtable}
\\usepackage{multirow}
\\usepackage{fancyhdr}
\\usepackage{lastpage}
\\usepackage{tabularx}
\\usepackage{ragged2e}
\\usepackage{calc}
\\usepackage{datetime}
\\usepackage{xcolor}
\\usepackage{hyperref}
\\usepackage{fontspec}
\\usepackage{enumitem}
\\usepackage{colortbl}
\\usepackage{booktabs}
\\usepackage{lipsum}

% Set default font
\\setmainfont[Path=./, Extension=.ttf, BoldFont=Comfortaa-Bold]{Comfortaa-Regular}

% Color settings
\\definecolor{companycolor}{RGB}{0, 51, 102}
\\definecolor{tableheader}{RGB}{240, 240, 240}
\\definecolor{tablerow}{RGB}{250, 250, 250}

% Improved table column types
\\newcolumntype{P}[1]{>{\\raggedright\\arraybackslash}p{#1}}
\\newcolumntype{L}{>{\\raggedright\\arraybackslash}X}
\\newcolumntype{R}{>{\\raggedleft\\arraybackslash}X}
\\newcolumntype{C}{>{\\centering\\arraybackslash}X}

% Better hyphenation
\\hyphenpenalty=10000
\\exhyphenpenalty=10000
\\tolerance=1
\\emergencystretch=\\maxdimen

% Header and footer settings
\\pagestyle{fancy}
\\fancyhf{}
\\renewcommand{\\headrulewidth}{0pt}
\\fancyfoot[C]{\\footnotesize Page \\thepage\\ of \\pageref{LastPage}}

% Custom commands
\\newcommand{\\quotationtitle}{Quotation}
\\newcommand{\\companyname}{Genuine Stationers \\& Gift Corner}
\\newcommand{\\companyaddress}{1/17/B Sikdar Real Estate, Road-6, Dhanmondi, Dhaka-1229}
\\newcommand{\\companyphoneone}{+8801711560963}
\\newcommand{\\companyphonetwo}{+8801971560963}
\\newcommand{\\companylandline}{+88 02 9114774}
\\newcommand{\\companyemailone}{gsgcreza@gmail.com}
\\newcommand{\\companyemailtwo}{gsmreza87@yahoo.com}

% Auto-generated quotation number
\\newcommand{\\quotationnumber}{${escapeLatex(quotation.quotationNumber)}}
\\newcommand{\\printdate}{\\today}

\\begin{document}

% =========================
% Company Header
% =========================
\\noindent
\\begin{minipage}[t]{\\textwidth}
\\vspace{0pt}

% -------------------------
% Left: Logo (fixed height)
% -------------------------
\\begin{minipage}[t]{0.35\\textwidth}
\\vspace{0pt}
\\includegraphics[width=0.8\\linewidth]{logo.jpg}
\\textbf{Growing by Innovation}
\\end{minipage}
\\hfill
% -------------------------
% Right: Name (top) + Details + QR
% -------------------------
\\begin{minipage}[t]{0.6\\textwidth}
\\vspace{0pt}

% Company Name (same level as logo)
{\\raggedleft
\\fontsize{16}{18}\\selectfont
\\textbf{\\textcolor{companycolor}{\\companyname}}
\\par}

\\vspace{4pt} % tight spacing under name

% -------- Text + QR row --------
\\noindent
\\begin{minipage}[t]{0.78\\linewidth}
\\vspace{0pt}
\\raggedleft
\\fontsize{7}{8}\\selectfont
\\linespread{1}\\selectfont

\\companyaddress\\\\[2pt]
Phone: \\companyphoneone, \\companyphonetwo\\\\[2pt]
\\companylandline\\\\[4pt]
\\companyemailone\\\\[4pt]
\\companyemailtwo
\\end{minipage}
\\hfill
\\begin{minipage}[t]{0.18\\linewidth}
\\vspace{0pt}
\\raggedleft
\\includegraphics[width=\\linewidth]{qr.jpg}
\\end{minipage}

\\end{minipage}

\\end{minipage}

\\vspace{10pt}

% Quotation title and info
\\noindent
\\begin{minipage}[t]{0.5\\textwidth}
\\textbf{To:}\\\\
${escapeLatex(quotation.contactPersonName || 'Valued Customer')}\\\\
${escapeLatex(quotation.companyName)}\\\\
${escapeLatex(quotation.companyAddress)}
\\end{minipage}
\\hfill
\\begin{minipage}[t]{0.45\\textwidth}
\\raggedleft
\\vspace{2pt}
{\\Large\\textbf{\\textcolor{companycolor}{QUOTATION}}}\\\\[8pt]
\\textbf{Quotation No.:} ${escapeLatex(quotation.quotationNumber)}\\\\
\\textbf{Date:} \\today
\\end{minipage}

\\vspace{10pt}

\\noindent\\textbf{Subject:} ${escapeLatex(
        quotation.subject || 'Quotation for Products and Services',
    )}

\\vspace{10pt}

{\\raggedright
Dear ${escapeLatex(
        quotation.contactPersonName?.split(' ')[0] || 'Sir/Madam',
    )},

\\vspace{10pt}
${bodyContent}
}

\\vspace{15pt}

% Items Table - SIMPLE AND ROBUST
\\begin{center}
\\footnotesize
\\renewcommand{\\arraystretch}{1.4}
\\begin{longtable}{|c|>{\\raggedright\\arraybackslash}p{2cm}|>{\\raggedright\\arraybackslash}p{3cm}|>{\\raggedright\\arraybackslash}p{3cm}|c|c|r|r|}
\\hline
\\textbf{Sl.} & \\textbf{Item Code} & \\textbf{Item Name} & \\textbf{Description} & \\textbf{Qty} & \\textbf{Unit} & \\textbf{Rate (BDT)} & \\textbf{Amount (BDT)} \\\\
\\hline
${itemsTableRows}
\\multicolumn{7}{|r|}{\\textbf{Sub Total:}} & ${formatCurrency(subTotal)} \\\\\\hline
\\multicolumn{7}{|r|}{\\textbf{Tax:}} & ${formatCurrency(taxAmount)} \\\\\\hline
\\multicolumn{7}{|r|}{\\textbf{Total Amount:}} & \\textbf{${formatCurrency(totalAmount)}} \\\\\\hline
\\end{longtable}
\\end{center}

\\vspace{10pt}

{\\raggedright
\\noindent\\textbf{In Words:} ${moneyInWords}
}

\\vspace{15pt}

\\noindent\\textbf{Terms \\& Conditions:}
\\begin{itemize}\\raggedright
\\item ${escapeLatex(
        quotation.generalTerms || '1. Goods will be supplied as per Quotation. 2. Prices are exclusive of VAT/Tax unless mentioned. 3. Delivery within 15 working days from the date of Purchase Order. 4. Payment Terms: 50% advance with PO, 50% before delivery. 5. Warranty: 1 year from the date of delivery. 6. Any changes in specification may affect price and delivery time. 7. Quotation valid for 30 days from the date of issue.',
    )}
\\item ${escapeLatex(
        quotation.paymentTerms || '1. 50% advance payment with Purchase Order. 2. 50% payment before delivery/dispatch of goods. 3. Payment through Bank Transfer/Cheque in favor of our company. 4. All payments must be cleared before goods are dispatched.',
    )}
\\item ${deliveryTerms}
\\item This quotation is valid until ${validUntil}
\\item Prices are subject to change without prior notice
\\item Goods will be supplied as per quotation
\\end{itemize}

\\vspace{15pt}

\\newpage

{\\raggedright
We sincerely look forward to the opportunity of being entrusted partner of your esteemed organization to contribute in your success.
Please do not hesitate to communicate for any further information or clarification. We value the possibility of building a long-term professional relationship with your esteemed organization.

\\vspace{0.5cm}
Thanks in advance.
}

\\vspace{30pt}
\\vfill

\\begin{center}
\\begin{minipage}{0.4\\textwidth}
    \\centering
    Tawhid\\\\[0.3cm]
    \\rule{6cm}{0.5pt}\\\\[0.3cm]
    Prepared by
\\end{minipage}
\\hfill
\\begin{minipage}{0.15\\textwidth}
    \\centering
    \\raisebox{-0.5\\height}{%
        \\includegraphics[width=\\linewidth]{mark.jpg}
    }
\\end{minipage}
\\hfill
\\begin{minipage}{0.4\\textwidth}
    \\centering
    M.A Latif Reza\\\\[0.3cm]
    \\rule{6cm}{0.5pt}\\\\[0.3cm]
    Approved by
\\end{minipage}
\\end{center}

\\end{document}`;
}
  /**
   * Copy necessary assets to temporary directory
   */
  private async copyAssets(tmpDirPath: string): Promise<void> {
    try {
      // List of possible asset locations
      const assetLocations = [
        path.join(process.cwd(), 'assets'),
        path.join(process.cwd(), 'public'),
        path.join(process.cwd(), 'static'),
        path.join(process.cwd(), 'fonts'),
        path.join(__dirname, '..', '..', 'assets'),
        path.join(__dirname, '..', '..', 'public'),
      ];

      // Assets to copy
      const assets = ['logo.jpg', 'qr.jpg', 'mark.jpg', 'logo.png', 'qr.png'];

      for (const asset of assets) {
        let assetCopied = false;
        
        for (const location of assetLocations) {
          const assetPath = path.join(location, asset);
          if (await fs.pathExists(assetPath)) {
            const destPath = path.join(tmpDirPath, asset);
            await fs.copyFile(assetPath, destPath);
            this.logger.log(`Copied asset: ${assetPath} to ${destPath}`);
            assetCopied = true;
            break;
          }
        }
        
        // Create placeholder if asset not found
        if (!assetCopied && (asset.includes('logo') || asset.includes('qr') || asset.includes('mark'))) {
          await this.createPlaceholderImage(path.join(tmpDirPath, asset));
        }
      }

      // Copy fonts
      const fontFiles = ['Comfortaa-Regular.ttf', 'Comfortaa-Bold.ttf'];
      for (const font of fontFiles) {
        let fontCopied = false;
        for (const location of assetLocations) {
          // Try directly in location
          let fontPath = path.join(location, font);
          if (await fs.pathExists(fontPath)) {
            await fs.copyFile(fontPath, path.join(tmpDirPath, font));
            this.logger.log(`Copied font: ${fontPath}`);
            fontCopied = true;
            break;
          }
          // Try in location/fonts
          fontPath = path.join(location, 'fonts', font);
          if (await fs.pathExists(fontPath)) {
            await fs.copyFile(fontPath, path.join(tmpDirPath, font));
            this.logger.log(`Copied font: ${fontPath}`);
            fontCopied = true;
            break;
          }
        }
        if (!fontCopied) {
          this.logger.warn(`Font not found: ${font}`);
        }
      }
    } catch (error) {
      this.logger.warn('Could not copy assets:', error.message);
    }
  }

  /**
   * Create placeholder image
   */
  private async createPlaceholderImage(filePath: string): Promise<void> {
    // Create a simple SVG placeholder
    const isLogo = filePath.includes('logo');
    const svgContent = isLogo 
      ? `<?xml version="1.0" encoding="UTF-8"?>
         <svg width="200" height="100" xmlns="http://www.w3.org/2000/svg">
           <rect width="200" height="100" fill="#f0f0f0"/>
           <text x="100" y="50" font-family="Arial" font-size="14" text-anchor="middle" fill="#666">LOGO</text>
         </svg>`
      : `<?xml version="1.0" encoding="UTF-8"?>
         <svg width="100" height="100" xmlns="http://www.w3.org/2000/svg">
           <rect width="100" height="100" fill="#f0f0f0"/>
           <text x="50" y="50" font-family="Arial" font-size="12" text-anchor="middle" fill="#666">QR</text>
         </svg>`;
    
    await fs.writeFile(filePath.replace('.jpg', '.svg').replace('.png', '.svg'), svgContent);
  }

  /**
   * Compile LaTeX to PDF using XeLaTeX
   */
  private async compileLatex(texFilePath: string, outputDir: string): Promise<Buffer> {
    const { execa } = await import("execa");
    
    try {
      // First pass
      await execa('xelatex', [
        '-interaction=nonstopmode',
        '-output-directory=' + outputDir,
        texFilePath,
      ], {
        cwd: outputDir,
        timeout: 30000,
      });

      // Second pass for references
      await execa('xelatex', [
        '-interaction=nonstopmode',
        '-output-directory=' + outputDir,
        texFilePath,
      ], {
        cwd: outputDir,
        timeout: 60000,
      });

      // Read PDF file
      const pdfPath = texFilePath.replace('.tex', '.pdf');
      if (!(await fs.pathExists(pdfPath))) {
        throw new Error(`PDF not generated at: ${pdfPath}`);
      }

      const pdfBuffer = await fs.readFile(pdfPath);
      this.logger.log(`PDF generated successfully: ${pdfBuffer.length} bytes`);
      
      return pdfBuffer;
    } catch (error) {
      // Read log file for debugging
      const logPath = texFilePath.replace('.tex', '.log');
      if (await fs.pathExists(logPath)) {
        const logContent = await fs.readFile(logPath, 'utf8');
        this.logger.error('LaTeX log content:', logContent);
      }
      
      throw new Error(`LaTeX compilation failed: ${error.message}`);
    }
  }


  async generateBillPdf(billId: string): Promise<Buffer> {
    const bill = await this.prisma.bill.findUnique({
      where: { id: billId },
      include: {
        items: { include: { inventory: { select: { productCode: true } } } },
        payments: { orderBy: { paymentDate: 'desc' } },
        buyerPO: {
          include: {
            quotation: {
              select: {
                companyName: true,
                companyAddress: true,
                companyContact: true,
                contactPersonName: true,
                paymentTerms: true,
              },
            },
          },
        },
        user: { select: { name: true } },
      },
    });
    if (!bill) throw new NotFoundException('Bill not found');

    const quote = bill.buyerPO.quotation;
    const totalPaid = currencyAmount(bill.payments.reduce(
      (sum, payment) => sum.plus(payment.amount),
      new Prisma.Decimal(0),
    )).toNumber();
    const latestPayment = bill.payments[0];
    const details: CorporateDocument = {
      title: 'Sales Bill',
      number: bill.billNumber,
      details: [
        ['Issue date', formatDate(bill.billDate)],
        ['Status', bill.status.replace(/_/g, ' ')],
        ['Purchase order', bill.poNumber ?? bill.buyerPO.poNumber],
        ['Purchase order date', formatDate(bill.poDate ?? bill.buyerPO.poDate)],
        ['Customer', bill.companyName ?? quote.companyName],
        ['Address', bill.companyAddress ?? quote.companyAddress],
        ['Contact', bill.companyName ? bill.contactPersonName : quote.contactPersonName],
        ['Phone', bill.companyName ? bill.companyContact : quote.companyContact],
        ['VAT registration', bill.vatRegNo],
        ['Code', bill.code],
        ['Vendor number', bill.vendorNo],
        ['Issued by', bill.user.name],
      ],
      columns: [
        { label: 'Item code', share: 0.15 },
        { label: 'Description', share: 0.38 },
        { label: 'Qty (pcs)', share: 0.11, align: 'right' },
        { label: 'Unit price', share: 0.18, align: 'right' },
        { label: 'Amount', share: 0.18, align: 'right' },
      ],
      rows: bill.items.map((item) => [
        item.productCode ?? item.inventory.productCode,
        [item.productDescription, item.packagingDescription].filter(Boolean).join(' – '),
        String(item.quantity),
        formatCurrency(item.unitPrice),
        formatCurrency(item.totalPrice),
      ]),
      summary: [
        ['Total billed', formatCurrency(bill.totalAmount)],
        ['VAT/tax as quoted', formatCurrency(bill.taxAmount)],
        ['Paid', formatCurrency(totalPaid)],
        ['Outstanding', formatCurrency(bill.dueAmount)],
        ['Latest payment', latestPayment && `${formatCurrency(latestPayment.amount)} on ${formatDate(latestPayment.paymentDate)}`],
        ['Payment terms', bill.companyName ? bill.paymentTerms : quote.paymentTerms],
        ['Notes', bill.notes],
        ['Cancellation reason', bill.cancellationReason],
      ],
      signatures: ['Prepared by', 'Approved by'],
    };
    return renderCorporateDocument(details);
  }

  async generateChallanPdf(challanId: string): Promise<Buffer> {
    const challan = await this.prisma.challan.findUnique({
      where: { id: challanId },
      include: {
        items: { include: { inventory: { select: { productCode: true, productName: true, description: true } } } },
        buyerPurchaseOrder: {
          include: {
            quotation: {
              select: {
                companyName: true,
                companyAddress: true,
                companyContact: true,
                contactPersonName: true,
              },
            },
            bills: {
              where: { status: { not: 'CANCELLED' } },
              select: { billNumber: true },
              orderBy: [{ billDate: 'desc' }, { id: 'desc' }],
            },
          },
        },
      },
    });
    if (!challan) throw new NotFoundException('Challan not found');

    const order = challan.buyerPurchaseOrder;
    const quote = order.quotation;
    const details: CorporateDocument = {
      title: 'Delivery Challan',
      number: challan.challanNumber,
      details: [
        ['Created date', formatDate(challan.createdAt)],
        ['Status', challan.status],
        ['Purchase order', order.poNumber],
        ['Purchase order date', formatDate(order.poDate)],
        ['Bill', order.bills.map((bill) => bill.billNumber).join(', ')],
        ['Customer', challan.companyName ?? quote.companyName],
        ['Delivery address', challan.deliveryAddress ?? quote.companyAddress],
        ['Contact', challan.companyName ? challan.contactPersonName : quote.contactPersonName],
        ['Phone', challan.companyName ? challan.companyContact : quote.companyContact],
        ['Dispatch date', challan.dispatchDate && formatDate(challan.dispatchDate)],
        ['Delivery date', challan.deliveryDate && formatDate(challan.deliveryDate)],
      ],
      columns: [
        { label: 'Item code', share: 0.17 },
        { label: 'Description', share: 0.53 },
        { label: 'Ordered', share: 0.14, align: 'right' },
        { label: 'Qty (pcs)', share: 0.16, align: 'right' },
      ],
      rows: challan.items.map((item) => [
        item.productCode ?? item.inventory.productCode,
        [item.productName ?? item.inventory.productName, item.productName ? item.productDescription : item.inventory.description]
          .filter(Boolean).join(' – '),
        item.orderedQuantity?.toString() ?? '–',
        String(item.quantity),
      ]),
      summary: [
        ['Total quantity', `${challan.items.reduce((total, item) => total + item.quantity, 0)} pcs`],
        ['Transport', challan.transportDetails],
        ['Recipient', challan.recipientName],
        ['Notes', challan.notes],
      ],
      signatures: ['Prepared by', 'Received by', 'Approved by'],
    };
    return renderCorporateDocument(details);
  }

  private numberToWords(num: number): string {
    // Simple implementation - you can enhance this
    const units = [
      '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
      'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
      'Seventeen', 'Eighteen', 'Nineteen'
    ];
    
    const tens = [
      '', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'
    ];
    
    if (num === 0) return 'Zero Taka Only';
    
    let integerPart = Math.floor(num);
    let decimalPart = Math.round((num - integerPart) * 100);
    
    let words = '';
    
    // Convert integer part
    if (integerPart >= 10000000) {
      words += this.convertCrore(integerPart, units, tens);
      integerPart %= 10000000;
    }
    
    if (integerPart >= 100000) {
      words += this.convertLakh(integerPart, units, tens);
      integerPart %= 100000;
    }
    
    if (integerPart >= 1000) {
      words += this.convertThousand(integerPart, units, tens);
      integerPart %= 1000;
    }
    
    if (integerPart >= 100) {
      words += this.convertHundred(integerPart, units, tens);
      integerPart %= 100;
    }
    
    if (integerPart > 0) {
      if (words !== '') words += ' ';
      if (integerPart < 20) {
        words += units[integerPart];
      } else {
        words += tens[Math.floor(integerPart / 10)];
        if (integerPart % 10 > 0) {
          words += ' ' + units[integerPart % 10];
        }
      }
    }
    
    words += words ? ' Taka' : 'Taka';
    
    // Convert decimal part (paisa)
    if (decimalPart > 0) {
      let paisaWords = '';
      if (decimalPart < 20) {
        paisaWords = units[decimalPart];
      } else {
        paisaWords = tens[Math.floor(decimalPart / 10)];
        if (decimalPart % 10 > 0) {
          paisaWords += ' ' + units[decimalPart % 10];
        }
      }
      words += ` and ${paisaWords} Paisa`;
    }
    
    return words + ' Only';
  }

  private convertCrore(num: number, units: string[], tens: string[]): string {
    const crore = Math.floor(num / 10000000);
    let words = '';
    
    if (crore >= 100) {
      words += this.convertHundred(crore, units, tens);
    } else if (crore >= 20) {
      words += tens[Math.floor(crore / 10)];
      if (crore % 10 > 0) {
        words += ' ' + units[crore % 10];
      }
    } else if (crore > 0) {
      words += units[crore];
    }
    
    return words + ' Crore ';
  }

  private convertLakh(num: number, units: string[], tens: string[]): string {
    const lakh = Math.floor(num / 100000);
    let words = '';
    
    if (lakh >= 100) {
      words += this.convertHundred(lakh, units, tens);
    } else if (lakh >= 20) {
      words += tens[Math.floor(lakh / 10)];
      if (lakh % 10 > 0) {
        words += ' ' + units[lakh % 10];
      }
    } else if (lakh > 0) {
      words += units[lakh];
    }
    
    return words + ' Lakh ';
  }

  private convertThousand(num: number, units: string[], tens: string[]): string {
    const thousand = Math.floor(num / 1000);
    let words = '';
    
    if (thousand >= 100) {
      words += this.convertHundred(thousand, units, tens);
    } else if (thousand >= 20) {
      words += tens[Math.floor(thousand / 10)];
      if (thousand % 10 > 0) {
        words += ' ' + units[thousand % 10];
      }
    } else if (thousand > 0) {
      words += units[thousand];
    }
    
    return words + ' Thousand ';
  }

  private convertHundred(num: number, units: string[], tens: string[]): string {
    const hundred = Math.floor(num / 100);
    return units[hundred] + ' Hundred ';
  }
}