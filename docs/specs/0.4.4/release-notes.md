# QuickFile 0.4.4

- Use an interactive HTML report's **Print** button to open the macOS print panel. QuickFile prints a snapshot of the report, up to 20 MiB. Check the preview before printing. External resources and images drawn on a canvas are omitted.
- Press **Command-Plus** or **Command-Minus** to zoom between 50% and 200%. **Command-0** resets the document to 100%. QuickFile remembers the zoom or PDF fit mode for each file in the sidebar across restarts. In Markdown, **Option-Command-0** now applies the Body style.
- Choose **Copy File** to paste the saved file into Finder or another app. Save first to include your edits. **Copy Plain Text** copies rendered HTML text or selectable text across all PDF pages. Scanned pages need a text layer.
- HTML previews now display MathML fractions, roots and other formulas. The Markdown outline stays in place when you switch documents. Entering macOS full screen puts keyboard focus on the active document.
- **Share with (Beta)** now shares saved files with messaging apps from the title bar only. AI agent actions and selection sharing have been removed. The menu shows known apps while it checks for changes.

## HTML version history

Switching to another saved HTML version, including **Current version**, starts a new interactive preview even if you chose static preview before switching. Scripts can load over HTTPS and read the preview contents. Open only trusted HTML. Choose **Return to Static Preview** to stop scripts and remote loading for the selected version.
