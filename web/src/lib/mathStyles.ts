let pending: Promise<void> | undefined;

/** Keep literal TeX visible until both the renderer and its local styles are ready. */
export function ensureMathStyles() {
  return pending ??= new Promise<void>((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = '/vendor/katex/katex.min.css';
    link.onload = () => resolve();
    link.onerror = () => {
      link.remove();
      pending = undefined;
      reject(new Error('KaTeX stylesheet unavailable'));
    };
    document.head.append(link);
  });
}
