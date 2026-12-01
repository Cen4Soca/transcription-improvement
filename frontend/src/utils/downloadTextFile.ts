/**
 * テキストをファイルとしてダウンロードさせる（ブラウザ上で Blob を作って保存する）。
 * CSV は BOM 付きの UTF-8 のまま渡す（Excel で文字化けしないように）。
 */
export function downloadTextFile(filename: string, text: string, mimeType = 'text/csv;charset=utf-8'): void {
  const blob = new Blob([text], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}
