import { useEffect, useRef, useState } from 'react';
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { t } from './i18n';
import { Notice } from './ui';

GlobalWorkerOptions.workerSrc = workerUrl;

/** One page. It is drawn when it comes near the screen, so a long document opens as fast as a short one. */
function Page({ pdf, number }: { pdf: PDFDocumentProxy; number: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [words, setWords] = useState('');
  useEffect(() => {
    const el = canvas.current!;
    let stop = () => {};
    const watch = new IntersectionObserver(([seen]) => {
      if (!seen.isIntersecting) return;
      watch.disconnect();
      void pdf.getPage(number).then(async (page) => {
        const { width } = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: (el.parentElement!.clientWidth * Math.min((devicePixelRatio || 1) * 1.5, 3)) / width });
        el.width = viewport.width;
        el.height = viewport.height;
        el.style.aspectRatio = `${viewport.width} / ${viewport.height}`;
        const drawing = page.render({ canvas: el, viewport });
        stop = () => drawing.cancel();
        await drawing.promise;
        setWords((await page.getTextContent()).items.map((i) => ('str' in i ? i.str : '')).join(' '));
      }).catch(() => {}); // closed in the meantime
    }, { rootMargin: '600px' });
    watch.observe(el);
    return () => { watch.disconnect(); stop(); };
  }, [pdf, number]);
  return <canvas ref={canvas} onClick={(e) => {
    // Where the user tapped stays in sight.
    const box = e.currentTarget.getBoundingClientRect(), scroller = e.currentTarget.closest('.preview')!, x = (e.clientX - box.left) / box.width, y = (e.clientY - box.top) / box.height, el = e.currentTarget;
    scroller.classList.toggle('zoomed');
    const now = el.getBoundingClientRect(), view = scroller.getBoundingClientRect();
    scroller.scrollBy(now.left + x * now.width - (view.left + view.width / 2), now.top + y * now.height - (view.top + view.height / 2));
  }} role="img" aria-label={`${t('Page {number}', { number })}. ${words}`} />;
}

export default function PdfView({ blob }: { blob: Blob }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [error, setError] = useState('');
  useEffect(() => {
    let gone = false, close = () => {};
    void blob.arrayBuffer().then((data) => {
      if (gone) return;
      const task = getDocument({ data });
      close = () => void task.destroy();
      task.promise.then((p) => { if (!gone) setPdf(p); }, () => { if (!gone) setError(t('This file cannot be shown here. Save it to open it in another app.')); });
    });
    return () => { gone = true; close(); };
  }, [blob]);
  return <><Notice>{error}</Notice>{pdf ? Array.from({ length: Math.min(pdf.numPages, 200) }, (_, i) => <Page key={i} pdf={pdf} number={i + 1} />) : !error && <p className="quiet">{t('Loading…')}</p>}</>;
}
