declare module 'pdfjs-dist' {
  export interface PdfTextItem {
    str: string;
    hasEOL?: boolean;
    transform: number[];
    width?: number;
  }
  export interface PdfTextMarkedContent {
    type: string;
  }
  export interface PdfPageProxy {
    getViewport(params: { scale: number }): { width: number; height: number };
    getTextContent(): Promise<{ items: Array<PdfTextItem | PdfTextMarkedContent> }>;
  }
  export interface PdfDocumentProxy {
    numPages: number;
    getPage(pageNumber: number): Promise<PdfPageProxy>;
  }
  export function getDocument(src: { data: Uint8Array }): { promise: Promise<PdfDocumentProxy> };
}
