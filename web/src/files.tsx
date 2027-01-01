import { createContext, lazy, Suspense, useContext, useEffect, useRef, useState } from 'react';
import { api, saveBlob } from './api';
import { size } from './format';
import { useAction, useResource, useWide } from './hooks';
import { highlight } from './highlight';
import { t } from './i18n';
import { Icon, Notice, Sheet, Text } from './ui';

/** Shows a file of the workspace over the page. */
export const OpenFile = createContext<(path: string) => void>(() => {});
export const useOpenFile = () => useContext(OpenFile);

const PdfView = lazy(() => import('./PdfView'));
const OFFICE = /\.(xlsx|xlsm|docx|pptx)$/i;
type Preview = { text?: string; partial?: boolean; sheets?: { name: string; more: boolean; rows: { text: string; bold?: boolean }[][] }[] };
const CODE = /\.(json|ya?ml|html?|xml|py|sh|js|ts|css|sql)$/i;
const PICTURE = /\.(png|jpe?g|webp|gif)$/i;
const TEXT = /\.(md|txt|csv|tsv|json|ya?ml|html?|xml|py|sh|js|ts|css|log|ics|vcf|sql)$/i;
/** Pictures are shown, unless they are very large. */
export const pictureType = ({ path, size }: { path: string; size: number }) => (size < 10_000_000 && PICTURE.exec(path)?.[1].toLowerCase().replace('jpg', 'jpeg').replace(/^/, 'image/')) || '';

/** Reads quotes and line breaks inside cells, as spreadsheets write them. */
function toCells(text: string, separator: string) {
  const rows: string[][] = [[]];
  let quoted = false, cell = '';
  for (let i = 0; i < text.length && rows.length <= 200; i++) {
    const c = text[i];
    if (c === '"') { if (quoted && text[i + 1] === '"') { cell += '"'; i++; } else quoted = !quoted; }
    else if (!quoted && (c === separator || c === '\n')) { rows.at(-1)!.push(cell.replace(/\r$/, '')); cell = ''; if (c === '\n') rows.push([]); }
    else cell += c;
  }
  if (cell) rows.at(-1)!.push(cell);
  return rows.filter((r) => r.some(Boolean));
}

function Content({ path, text }: { path: string; text: string }) {
  if (/\.md$/i.test(path)) return <Text>{text}</Text>;
  if (/\.[ct]sv$/i.test(path)) {
    const line = text.split('\n', 1)[0];
    const [head, ...rows] = toCells(text, /\.tsv$/i.test(path) ? '\t' : line.split(';').length > line.split(',').length ? ';' : ',');
    return <div className="prose"><table><thead><tr>{head?.map((c, i) => <th key={i}>{c}</th>)}</tr></thead><tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody></table></div>;
  }
  if (CODE.test(path)) return <pre className="plain-text whole-lines" dir="ltr">{highlight(text, path.split('.').at(-1))}</pre>;
  return <pre className="plain-text" dir="auto">{text}</pre>;
}

/** A Word, Excel or PowerPoint file as far as it can be shown without its own program. */
function Office({ path }: { path: string }) {
  const { data, error } = useResource<Preview>(`/files/preview?path=${encodeURIComponent(path)}`);
  const [shown, setShown] = useState(0);
  const sheet = data?.sheets?.[shown];
  if (error) return <p className="quiet">{error}</p>;
  if (!data) return <p className="quiet">{t('Loading…')}</p>;
  return <>
    <p className="quiet small-print">{t('The contents, without the layout.')} {data.partial && <b>{t('Some parts, such as pictures or notes, are not shown here. Save the file to see everything.')}</b>}</p>
    {data.sheets && data.sheets.length > 1 && <div className="row">{data.sheets.map((s, i) => <button key={s.name} className="small" aria-pressed={i === shown} onClick={() => setShown(i)}>{s.name}</button>)}</div>}
    {data.text !== undefined && <Text>{data.text}</Text>}
    {sheet && <div className="prose sheet-table"><table><tbody>{sheet.rows.map((r, i) => <tr key={i}>{r.map((c, j) => {
      // A title usually runs on over the empty cells after it.
      if (!c.text && r.slice(0, j).filter((x) => x.text).length === 1 && r[0].text && r.slice(1).every((x) => !x.text)) return null;
      const alone = !!c.text && !j && r.slice(1).every((x) => !x.text);
      return <td key={j} colSpan={alone ? r.length : undefined}>{c.bold ? <b>{c.text}</b> : c.text}</td>;
    })}</tr>)}</tbody></table></div>}
    {sheet?.more && <p className="quiet">{t('There are more rows in the file.')}</p>}
  </>;
}

export function FileSheet({ path, onClose }: { path: string; onClose: () => void }) {
  const name = path.split('/').at(-1)!;
  const [blob, setBlob] = useState<Blob>();
  const [url, setUrl] = useState('');
  const [text, setText] = useState<string>();
  const [error, setError] = useState('');
  const action = useAction();
  useEffect(() => {
    let gone = false, made = '';
    api.blob(`/files/content?path=${encodeURIComponent(path)}`).then(async (b) => {
      const words = TEXT.test(path) && b.size < 1_000_000 ? await b.text() : undefined;
      if (gone) return;
      setBlob(b);
      setText(words);
      if (PICTURE.test(path)) setUrl((made = URL.createObjectURL(new Blob([b], { type: pictureType({ path, size: 0 }) }))));
    }, (e: Error) => { if (!gone) setError(e.message); });
    return () => { gone = true; URL.revokeObjectURL(made); };
  }, [path]);
  const pdf = blob && /\.pdf$/i.test(path), office = OFFICE.test(path);
  const file = blob && new File([blob], name, { type: blob.type });
  return (
    <Sheet title={name} wide={!!url || text !== undefined || pdf || office} onClose={onClose}>
      <Notice>{error || action.error}</Notice>
      {!blob && !error && !office && <p className="quiet">{t('Loading…')}</p>}
      {url ? <div className="preview"><img src={url} alt={name} /></div> : text !== undefined ? <div className="preview" tabIndex={0}><Content path={path} text={text} /></div>
        : pdf ? <div className="preview pages" tabIndex={0}><Suspense fallback={<p className="quiet">{t('Loading…')}</p>}><PdfView blob={blob} /></Suspense></div>
        : office ? <div className="preview" tabIndex={0}><Office path={path} /></div>
        : blob && <p className="quiet">{t('Save this file to open it in another app.')} {size(blob.size)}</p>}
      {file && <div className="row foot">
        <button className="primary" onClick={() => saveBlob(file, name)}>{t('Download')}</button>
        {navigator.canShare?.({ files: [file] }) && <button onClick={() => void navigator.share({ files: [file] }).catch(() => {})}>{t('Share')}</button>}
      </div>}
    </Sheet>
  );
}

/** Fetched when it comes into view. */
function Thumb({ path }: { path: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [url, setUrl] = useState('');
  useEffect(() => {
    let made = '', gone = false;
    const seen = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return;
      seen.disconnect();
      api.blob(`/files/content?path=${encodeURIComponent(path)}`).then((b) => { if (!gone) setUrl((made = URL.createObjectURL(new Blob([b], { type: pictureType({ path, size: 0 }) })))); }, () => {});
    });
    seen.observe(ref.current!);
    return () => { gone = true; seen.disconnect(); URL.revokeObjectURL(made); };
  }, [path]);
  return <span ref={ref} className="kind">{url ? <img src={url} alt="" /> : <Icon name="picture" />}</span>;
}

/** The first lines of a file with text. */
function Peek({ path }: { path: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [text, setText] = useState('');
  useEffect(() => {
    let gone = false;
    const seen = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return;
      seen.disconnect();
      api.blob(`/files/content?path=${encodeURIComponent(path)}`).then((b) => b.slice(0, 700).text()).then((s) => { if (!gone) setText(s); }, () => {});
    });
    seen.observe(ref.current!);
    return () => { gone = true; seen.disconnect(); };
  }, [path]);
  return <span ref={ref} className="peek" dir="auto" aria-hidden="true">{text}</span>;
}

/** A file as something to tap. A long name keeps its ending, which says what it is. */
export function FileCard({ path, name = path.split('/').at(-1)!, bytes, note = bytes === undefined ? '' : size(bytes), thumb }: { path: string; name?: string; bytes?: number; note?: string; /** Shows a small version of a picture. */ thumb?: boolean }) {
  const open = useOpenFile();
  const [, stem, ending] = /^(.*?)(\.\w{1,5})?$/s.exec(name)!;
  const wide = useWide();
  return (
    <button type="button" className="file-card" onClick={() => open(path)}>
      {thumb && PICTURE.test(path) ? <Thumb path={path} /> : thumb && wide && (CODE.test(path) || /\.(txt|md|csv|tsv|log)$/i.test(path)) ? <Peek path={path} /> : <span className="kind"><Icon name={PICTURE.test(path) ? 'picture' : /\.(csv|tsv|xls\w?)$/i.test(path) ? 'table' : CODE.test(path) ? 'code' : 'file'} /></span>}<span><span className="name" dir="ltr"><span>{stem}</span>{ending}</span>{note && <small>{note}</small>}</span>
    </button>
  );
}
