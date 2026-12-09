/**
 * Lataa selaimessa muodostetun tekstitiedoston (esim. CSV). Object URL vapautetaan vasta hetken
 * päästä: Safari aloittaa latauksen vasta click()-kutsun jälkeen, ja heti vapautettu URL voi jättää
 * latauksen tyhjäksi tai jumiin.
 */
export function downloadTextFile(content: string, filename: string, type = 'text/csv;charset=utf-8'): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
