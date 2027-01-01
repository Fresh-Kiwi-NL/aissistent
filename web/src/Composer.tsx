import { useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { api, newMark, type FileRef } from './api';
import { fitImage } from './images';
import { pictureType } from './files';
import { useAction } from './hooks';
import { deliver, forgetUnsent, onReturned, onWaiting, takeBack, takeUnsent, waitingFor } from './outbox';
import { Icon, Notice, SpeechContext } from './ui';
import { canRecord, record, toText, type Recording } from './voice';
import { t } from './i18n';

type Props = {
  placeholder: string; draftKey: string; initialFiles?: FileRef[]; working?: boolean; autoFocus?: boolean; children?: ReactNode;
  /** The request that sends it, kept for when the app is closed before it arrived. */
  toRequest: (text: string, files: FileRef[], mark: string) => { path: string; body: unknown };
  onSend: (request: { path: string; body: unknown }) => Promise<unknown>; onStop?: () => void;
};

/** A small picture, so it is clear which photo goes along. */
function Thumb({ file }: { file: FileRef }) {
  const [url, setUrl] = useState('');
  const type = pictureType(file);
  useEffect(() => {
    if (!type) return;
    let made = '', gone = false;
    api.blob(`/files/content?path=${encodeURIComponent(file.path)}`).then((b) => { if (!gone) setUrl((made = URL.createObjectURL(new Blob([b], { type })))); }, () => {});
    return () => { gone = true; URL.revokeObjectURL(made); };
  }, [file.path, type]);
  return url ? <img src={url} alt="" /> : null;
}

/** The server refuses more than this. */
const MOST = 10;
export function Composer({ placeholder, draftKey, initialFiles = [], working, autoFocus, children, toRequest, onSend, onStop }: Props) {
  const key = `draft:${draftKey}`;
  const [unsent] = useState(() => takeUnsent(draftKey));
  const [text, setText] = useState(() => [unsent?.text, localStorage.getItem(key)].filter(Boolean).join('\n'));
  const [files, setFiles] = useState<FileRef[]>(() => [...unsent?.files ?? [], ...(JSON.parse(localStorage.getItem(`files:${draftKey}`) ?? 'null') as FileRef[] | null) ?? initialFiles]);
  const waiting = useSyncExternalStore(onWaiting, () => waitingFor(draftKey));
  const mark = useRef(unsent?.mark ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(unsent?.error ?? '');
  const voice = useAction();
  const [uploads, setUploads] = useState(0);
  const [uploadError, setUploadError] = useState('');
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const [recording, setRecording] = useState<Recording>();
  const [silent, setSilent] = useState(false);
  const bar = useRef<HTMLSpanElement>(null);
  const speech = useContext(SpeechContext) && canRecord();
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => { if (text) localStorage.setItem(key, text); else localStorage.removeItem(key); }, [key, text]);
  useEffect(() => { if (files.length) localStorage.setItem(`files:${draftKey}`, JSON.stringify(files)); else localStorage.removeItem(`files:${draftKey}`); }, [draftKey, files]);
  // From here on it is part of the draft.
  useEffect(() => { forgetUnsent(draftKey); }, [draftKey]);
  useEffect(() => onReturned(draftKey, (back) => {
    mark.current = back.mark;
    setText((later) => [back.text, later].filter(Boolean).join('\n'));
    setFiles((later) => [...back.files, ...later]);
    setError(back.error ?? '');
  }), [draftKey]);
  useEffect(() => {
    const el = area.current!;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  /** One after the other. Files that are added in the meantime join the line. */
  const upload = (list: Iterable<File>) => {
    setUploadError('');
    const chosen = [...list], room = MOST - files.length - uploads;
    if (chosen.length > room) setUploadError(t('A message can have {number} files at most.', { number: MOST }));
    for (const file of chosen.slice(0, Math.max(0, room))) {
      setUploads((n) => n + 1);
      queue.current = queue.current.then(async () => {
        const form = new FormData();
        form.set('file', await fitImage(file));
        const saved = await api.post<FileRef>('/files', form);
        setFiles((f) => [...f, saved]);
      }).catch((e) => setUploadError(`${file.name}: ${(e as Error).message}`)).finally(() => setUploads((n) => n - 1));
    }
  };
  /** Speech ends up in the text field, so it can be checked before it is sent. */
  const dictate = () => {
    if (recording) return recording.stop();
    void voice.run(async () => {
      setSilent(false);
      const mine = await record({ onLevel: (level) => bar.current?.style.setProperty('--level', String(level)) });
      setRecording(mine);
      try {
        const file = await mine.done;
        if (!file) return;
        setRecording(undefined);
        const said = (await toText(file)).trim();
        if (!said) return setSilent(true);
        setText((t) => [t.trimEnd(), said].filter(Boolean).join(' '));
      } finally { setRecording(undefined); }
      area.current?.focus();
    });
  };
  const ready = !busy && !voice.busy && !uploads && (!!text.trim() || files.length > 0);
  const submit = () => {
    if (!ready) return;
    // The mark stays the same until it worked, or until something changed.
    const content = JSON.stringify([text.trim(), files.map((f) => f.path)]);
    if (!mark.current.endsWith(content)) mark.current = newMark() + content;
    // The field is free right away, so the next thought can be typed while this one is on its way.
    const request = toRequest(text.trim(), files, mark.current.slice(0, 32));
    const unsent = { text, files, mark: mark.current, request, at: Date.now() };
    setText('');
    setFiles([]);
    setError('');
    setBusy(true);
    mark.current = '';
    void deliver(draftKey, unsent, () => onSend(request)).finally(() => setBusy(false));
  };

  return (
    <form className={`composer ${working ? 'working-on' : ''}`} onSubmit={(e) => { e.preventDefault(); submit(); }}
      onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); upload(e.dataTransfer.files); }}>
      <Notice>{error || voice.error || uploadError}</Notice>
      {waiting && <div className="offline-message" role="status">
        <p dir="auto">{waiting.text || waiting.files.map((f) => f.name).join(', ')}</p>
        <small>{t('There is no connection. This is sent by itself as soon as there is.')}</small>
        <button type="button" className="plain small" onClick={() => takeBack(draftKey)}><Icon name="pen" />{t('Edit')}</button>
      </div>}
      {files.length > 0 && (
        <ul className="chips">{files.map((f) => (
          <li key={f.path}><Thumb file={f} /><span>{f.name}</span><button type="button" className="plain" aria-label={t('Remove {name}', { name: f.name })} onClick={() => setFiles(files.filter((x) => x !== f))}><Icon name="close" /></button></li>
        ))}</ul>
      )}
      {(uploads > 0 || (busy && !waiting)) && <small role="status">{uploads > 0 ? t('Uploading…') : t('Sending…')}</small>}
      {(voice.busy || silent) && <p className="hearing" role="status">
        {recording ? <><span className="level" ref={bar} aria-hidden="true" />{t('I am listening. Tap the square when you are done.')}</> : voice.busy ? t('Writing it down…') : t('I heard nothing. Try it again, a bit closer to the microphone.')}
      </p>}
      <textarea ref={area} dir={text ? 'auto' : undefined} rows={1} value={text} placeholder={placeholder} aria-label={placeholder} autoFocus={autoFocus} enterKeyHint="enter"
        onChange={(e) => { setText(e.target.value); setSilent(false); }}
        onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); upload(e.clipboardData.files); } }}
        onKeyDown={(e) => {
          // On a phone the enter key makes a new line, as people expect there.
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); submit(); }
        }} />
      <div className="row">
        <input ref={picker} type="file" multiple hidden onChange={(e) => { upload([...e.target.files!]); e.target.value = ''; }} />
        <button type="button" className="plain" aria-label={t('Attach files')} onClick={() => picker.current!.click()}><Icon name="clip" /></button>
        {speech && <button type="button" className={`plain ${recording ? 'recording' : ''}`} aria-label={recording ? t('Stop recording') : t('Dictate')} disabled={voice.busy && !recording} onClick={dictate}><Icon name={recording ? 'stop' : 'mic'} /></button>}
        {children}
        <span className="end">
          {working && <button type="button" className="round primary halt" aria-label={t('Stop')} onClick={onStop}><Icon name="stop" /></button>}
          {(!working || text.trim() || files.length > 0) && <button className="round primary" aria-label={t('Send')} disabled={!ready}><Icon name="send" /></button>}
        </span>
      </div>
    </form>
  );
}
