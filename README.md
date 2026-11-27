# Books are ladders for humanity's progress

English · [简体中文](README.zh-CN.md)

## What it does

A Codex plugin for reading research papers. Finding Zotero hard to set up and use, or tired of paying separately for a paper reader? This plug-and-play reader uses your existing Codex allowance and is free to use with your Codex account. Import a PDF, read a structured analysis alongside the original, and jump from a claim to the page it cites. Highlight passages, save notes, and ask Codex questions in a separate conversation for each paper. The reader also explains figures, translates the paper, and exports your reading material to Markdown.

## Installation

1. Install Node.js 22.13 or newer with npm, and a Codex CLI version that supports `codex plugin`. Run `codex login` on the computer that will run the reader to enable AI features.
2. Clone this repository or download and extract its source ZIP. Use the root folder containing `README.md` and `.agents/`.
3. Register the local marketplace and install the plugin. Replace the placeholder with the absolute path to that root folder.

   ```sh
   codex plugin marketplace add "<absolute path to this repository>"
   codex plugin add paper-reader@literature-tools
   ```

   After registering the marketplace, you can also install **Books are ladders for humanity's progress** from **文献工具** (`literature-tools`) in Codex Desktop.

4. In a Codex chat, say **“Use Books are ladders for humanity's progress to read this PDF.”** Attach a PDF or provide its local path. Codex installs missing dependencies, starts or reuses the local reader, and imports the file. Ask it to open the reader without a file to browse the library. Codex Desktop can use its built-in browser, and the launcher also returns a link for a regular browser.

The first launch may need internet access to install dependencies. The reader can start before you sign in. If an AI feature asks you to sign in, run `codex login` and retry.

## Main features

Use the language menu in the upper-right corner to choose **English** or **简体中文**.

### Import and organize papers

- Choose **Import PDF** or drop a file onto the library. Import starts analysis in the background.
- Create nested folders with **New folder**. Imports go into the selected folder. Right-click an entry to move it or edit its bibliographic details. Restore deleted entries from **Recently deleted**.
- Use PDFs with selectable text, up to 150 pages and 50 MB. Run OCR on scanned PDFs before importing them.

### Read the analysis and check sources

- Open **Full analysis** and use **Contents** to jump between sections. Open **PDF** from the top bar to read the original alongside the analysis.
- Hover over a **Source** label to preview the excerpt. When the PDF pane is open, the reader briefly brings the cited lines into view and highlights them. Moving the pointer away restores the prior PDF position. Click the label to stay at the cited location.
- Use the PDF toolbar to jump to a page and zoom. In **PDF view settings**, you can rotate pages and switch between continuous and page-by-page scrolling or single- and two-page layouts. Hold Ctrl while scrolling over the PDF to zoom. Drag the dividers to resize the panes, or focus a divider and use the arrow keys.

### Highlight, take notes, and ask Codex

- Select text in **Full analysis**, **Figure analysis**, or **Full translation**. Use the selection menu to add a note, choose a highlight color, or apply text styles.
- Hover over a passage with a note to preview it. Open **Notes and annotations** to browse your notes and click one to return to its passage.
- Open **AI chat** from the top bar. Ask a question directly, or choose **Quote selection** for one or more passages before sending. The conversation is saved per paper, and replies render in Markdown.
- When a question needs evidence, Codex receives relevant text from the PDF. For a paper-wide check it can review the text layer in batches. Scanned passages and formulas that are missing from the text layer may need to be checked in the original PDF.
- At the bottom of the chat, **Turn** shows the latest token total. **Context** compares the paper's cumulative recorded usage with the model's full context window, so the ratio can exceed 100%. Select the eye icon for details.

### Explain figures and translate the paper

- Open **Figure analysis** to see what each detected figure shows and where it appears in the PDF.
- Open **Full translation** and choose **Translate full paper**. The target language follows the interface language. The translation is organized by PDF page and retains the original figures and references.

### Export Markdown

Open **Export Markdown** and select any generated **Full analysis**, **Figure analysis**, or **Full translation**. Choose whether to include notes, highlights, and text styles, then select **Download Markdown**. Multiple selections or exports with images are bundled in a ZIP.

## Settings and local data

- Open **Settings** to set the language, focus, and writing style for new analyses or restore the default prompt. **Show sources in analysis** is enabled by default and asks Codex for one to three citations where evidence is needed. Regenerating an analysis creates a new version. The version selector in the contents pane opens earlier versions.
- The reader saves PDFs, analyses, notes, highlights, chat history, and settings in `.paper-reader/`. The folder is in the project when running from source and in your home directory when launching the installed plugin independently. Set `PAPER_READER_DATA` to choose another location.
- AI requests are processed through your local Codex CLI session. Depending on the operation, Codex receives extracted text, quoted passages, chat context, or figure images.

## Run from source

On Windows, double-click [Start Reader.cmd](Start%20Reader.cmd) in the project folder. It installs missing dependencies, starts or reuses the local service, and opens the library in your default browser. AI features use the account signed in through `codex login`.

To start the service manually, run these commands from the project root.

```sh
npm ci
npm start
```

Open [the local reader](http://127.0.0.1:47328/) in your browser. Run `npm test` from the repository root to check the import, analysis, annotations, chat, and export flows with fixed model responses.

If your Codex connection repeatedly fails over WebSockets, set `PAPER_READER_HTTPS=1` before starting the reader to use HTTPS with the same login.

## License

This project is licensed under the [MIT License](LICENSE). Copyright © 2026 HeLiang2105138356. Third-party dependencies are distributed under their respective licenses.
