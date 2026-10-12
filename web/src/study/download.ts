/**
 * Browser download of JSON data (the "Export JSON" fallback when uploads fail). Uses the DOM.
 */

/**
 * Serialises `data` and saves it as `filename` through a temporary object URL and anchor.
 * Compact by default: a session log holds ~10^5 pointer events, and indentation would
 * roughly double the file.
 */
export function downloadJson(filename: string, data: unknown, pretty = false): void {
  const json = JSON.stringify(data, null, pretty ? 2 : undefined);
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoking synchronously can cancel the download in some browsers; give it time to start.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
