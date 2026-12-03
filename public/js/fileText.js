// Reads the text of a PDF, CSV or TXT file in the browser, so the server only
// ever sees plain text. PDF reading uses pdf.js from cdnjs.
const PDFJS = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js";
const PDFJS_WORKER = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PAGES = 40;
export const MAX_TEXT = 60000;

function loadPdfJs() {
  if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = PDFJS;
    s.onload = () => {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
      resolve(window.pdfjsLib);
    };
    s.onerror = () => reject(new Error("Could not load the PDF reader. Check your connection."));
    document.head.appendChild(s);
  });
}

export async function readFileText(file) {
  if (!file) throw new Error("Choose a file first.");
  if (file.size > MAX_BYTES) throw new Error("That file is too large (10 MB maximum).");
  const name = file.name.toLowerCase();
  let text = "";
  if (name.endsWith(".pdf") || file.type === "application/pdf") {
    const pdfjs = await loadPdfJs();
    const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
    const pages = Math.min(doc.numPages, MAX_PAGES);
    const parts = [];
    for (let i = 1; i <= pages; i++) {
      const content = await (await doc.getPage(i)).getTextContent();
      // New line whenever the text moves down the page.
      let lastY = null;
      let line = "";
      for (const it of content.items) {
        const y = it.transform[5];
        if (lastY !== null && Math.abs(y - lastY) > 2) {
          parts.push(line.trim());
          line = "";
        }
        line += it.str + " ";
        lastY = y;
      }
      parts.push(line.trim());
    }
    text = parts.filter(Boolean).join("\n");
  } else if (/\.(csv|txt|tsv)$/.test(name) || file.type.startsWith("text/")) {
    text = await file.text();
  } else {
    throw new Error("Use a PDF, CSV or TXT file. (For Excel, choose Save As CSV first.)");
  }
  text = text.trim();
  if (text.length < 50) throw new Error("No readable text found. A scanned PDF (a photo of pages) cannot be read.");
  return text.slice(0, MAX_TEXT);
}
