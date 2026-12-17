import { useEffect, useRef, useState, type ReactNode } from 'react';
import { reviewDocument } from '../reviewDocument';
import type { ReadInputHtml, UserInputQuestion } from '../types';

type EvidenceProps = {
  requestId: string;
  question: UserInputQuestion;
  readHtml?: ReadInputHtml;
  compact?: boolean;
  onPreview?: (images: PreviewImage[]) => void;
};

export function ReviewSamples({ requestId, questions, readHtml, children, onRevise }: {
  requestId: string; questions: UserInputQuestion[]; readHtml?: ReadInputHtml;
  children?: ReactNode; onRevise?: () => void;
}) {
  const [selected, setSelected] = useState(0);
  const [images, setImages] = useState<PreviewImage[]>([]);
  const examples = useRef<HTMLElement>(null);
  const samples = questions.filter(question => !question.submit_if_all);
  const index = selected < samples.length ? selected : 0;
  if (!samples.length) return children;
  const sample = samples[index];
  return <>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h3 className="text-base font-semibold tracking-tight text-slate-950">候选评分标准与推荐打分</h3>
        {onRevise && <button type="button" onClick={onRevise}
          className="mt-1 text-xs font-medium text-indigo-700 hover:underline">修改评分标准</button>}
      </div>
      <button type="button" onClick={() => {
        examples.current?.focus({preventScroll: true});
        examples.current?.scrollIntoView({block:'start'});
      }} className="flex max-w-full flex-wrap items-center gap-2 rounded-xl border border-indigo-100 bg-indigo-50/60 p-2 text-left hover:border-indigo-400">
        {images.length > 0 && <span className="flex min-w-0 gap-1">
          {images.slice(0, 2).map((image, i) =>
            <img key={i} src={image.src} alt="" className="h-12 w-20 min-w-0 rounded object-contain" />)}
        </span>}
        <span className="grid gap-0.5 px-1 text-xs text-indigo-950">
          <span>样例 {index + 1}{sample.overall_score != null &&
            <> · 推荐 <strong className="text-sm tabular-nums">{displayScore(sample.overall_score)} / 100</strong></>}</span>
          <span className="font-medium text-indigo-700">{images.length ? '查看图片与分项打分' : '查看样例与分项打分'} ↓</span>
        </span>
      </button>
    </div>
    {children}
    <section ref={examples} tabIndex={-1} aria-label="评分样例" className="min-w-0 space-y-2 outline-none">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h4 className="font-semibold text-slate-900" aria-live="polite">样例 {index + 1} / {samples.length}</h4>
      {samples.length > 1 && <div role="group" aria-label="切换样例" className="flex flex-wrap items-center gap-1">
        {samples.map((question, i) => <button key={question.id} type="button" aria-label={'查看样例 ' + (i + 1)}
          aria-pressed={i === index} onClick={() => {
            if (i !== index) { setImages([]); setSelected(i); }
          }}
          className="size-8 rounded-lg border border-slate-200 bg-white text-sm tabular-nums hover:border-indigo-400 aria-pressed:border-indigo-600 aria-pressed:bg-indigo-600 aria-pressed:text-white">
          {i + 1}
        </button>)}
      </div>}
    </div>
    <ReviewEvidence requestId={requestId} question={sample} readHtml={readHtml} onPreview={setImages} />
    </section>
  </>;
}

function displayScore(score: number) {
  return (score * 100).toLocaleString('zh-CN', {maximumFractionDigits: 2});
}

export function ReviewEvidence({requestId, question, readHtml, compact, onPreview}: EvidenceProps) {
  const score = question.overall_score;
  const ratings = <dl aria-label="分项判分及理由" className="@container min-w-0 divide-y divide-slate-100 [overflow-wrap:anywhere]">
    {question.review_fields?.map(field => <div
      className="grid gap-x-4 gap-y-1 py-1.5 first:pt-0 last:pb-0 @xl:grid-cols-[minmax(9rem,1fr)_minmax(0,2fr)]" key={field.id}>
      <dt className="flex flex-wrap items-baseline gap-x-2 gap-y-1 font-medium text-slate-900">
        {field.label}
        <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs text-slate-800">{field.machine_level}</span>
        {field.previous_level != null && <span className="text-xs font-normal text-slate-500">上轮 {field.previous_level}</span>}
      </dt>
      <dd className="whitespace-pre-wrap text-[13px] leading-5 text-slate-600">{field.reason}</dd>
    </div>)}
  </dl>;
  return <div className="@container min-w-0 space-y-2 rounded-xl border border-slate-200 bg-white p-2.5">
    {score != null && <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-indigo-50 px-3 py-1 text-indigo-950">
      <span className="font-medium">推荐得分</span>
      <span className="tabular-nums"><strong className="text-2xl font-semibold">{displayScore(score)}</strong> / 100</span>
      {question.previous_score != null && <span className="ml-auto text-xs text-slate-600">上轮 {displayScore(question.previous_score)} / 100</span>}
    </div>}
    {question.evidence && readHtml
      ? <EvidencePreview key={JSON.stringify([requestId, question.id, question.evidence.sha256])}
          requestId={requestId} question={question} compact={compact} readHtml={readHtml} onPreview={onPreview}>{ratings}</EvidencePreview>
      : <>
        {question.evidence && <p role="alert" className="text-amber-800">暂时无法读取这条样例的证据，请选择待补。</p>}
        {ratings}
      </>}
  </div>;
}

type PreviewImage = {src: string; alt: string; caption: string};

function imageLabel(value?: string | null) {
  const text = value?.trim();
  return text && text.length <= 100 && !/^(?:[[{/]|data:)|:\/\/|public_data\//i.test(text) ? text : '';
}

function parseEvidence(html: string) {
  const source = reviewDocument(html);
  // Template contents stay inert. Only embedded raster data can reach the page's img elements.
  const template = document.createElement('template');
  template.innerHTML = source;
  const images: PreviewImage[] = [];
  if (template.content.querySelector('svg')) return {source, images};
  for (const element of template.content.querySelectorAll('img[src]')) {
    const src = element.getAttribute('src')?.trim();
    if (!src || !/^data:image\/(?:png|jpe?g|webp|gif|avif|bmp);base64,[a-z0-9+/\s]+=*$/i.test(src)) continue;
    const alt = imageLabel(element.getAttribute('alt'));
    const caption = imageLabel(element.closest('figure')?.querySelector('figcaption')?.textContent) || alt;
    if (images.some(image => image.src === src && image.caption === caption)) continue;
    images.push({src, alt: alt || caption || '样例图片 ' + (images.length + 1), caption});
  }
  return {source, images};
}

type Evidence = ReturnType<typeof parseEvidence>;
const cache = new WeakMap<UserInputQuestion, {reader: ReadInputHtml; requestId: string; result: Promise<Evidence>}>();

function loadEvidence(requestId: string, question: UserInputQuestion, reader: ReadInputHtml) {
  const cached = cache.get(question);
  if (cached?.reader === reader && cached.requestId === requestId) return cached.result;
  const result = reader(requestId, question.id).then(({html}) => parseEvidence(html));
  cache.set(question, {reader, requestId, result});
  void result.catch(() => { if (cache.get(question)?.result === result) cache.delete(question); });
  return result;
}

function EvidencePreview({requestId, question, readHtml, compact, children, onPreview}: EvidenceProps & {readHtml: ReadInputHtml; children: ReactNode}) {
  const container = useRef<HTMLDivElement>(null);
  const [evidence, setEvidence] = useState<Evidence>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [details, setDetails] = useState(false);
  useEffect(() => {
    let active = true;
    const load = () => {
      setFailed(false);
      void loadEvidence(requestId, question, readHtml).then(data => {
        if (!active) return;
        setEvidence(data);
        onPreview?.(data.images);
      }).catch(() => { if (active) setFailed(true); });
    };
    if (compact && container.current && typeof IntersectionObserver !== 'undefined') {
      const observer = new IntersectionObserver(entries => {
        if (active && entries.some(entry => entry.isIntersecting)) {
          observer.disconnect();
          load();
        }
      }, {rootMargin:'200px'});
      observer.observe(container.current);
      return () => { active = false; observer.disconnect(); };
    }
    load();
    return () => { active = false; };
  }, [requestId, question, readHtml, compact, attempt, onPreview]);
  const original = evidence && <iframe sandbox="" referrerPolicy="no-referrer" title="完整样例证据"
    srcDoc={evidence.source} className="h-96 w-full resize-y rounded-lg border bg-white" />;
  const multi = (evidence?.images.length ?? 0) > 1;
  return <div ref={container} className={multi ? 'space-y-2' : 'grid min-w-0 gap-3 @2xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]'}>
    <div className="min-w-0">
      {failed ? <button type="button" className="rounded border px-3 py-2 text-indigo-700" onClick={() => setAttempt(n => n + 1)}>
        证据加载失败，点击重试
      </button> : !evidence ? <div role="status" className="grid min-h-40 place-items-center rounded-lg bg-slate-50 text-slate-500">正在加载样例证据…</div>
        : !evidence.images.length ? original :
          <div className={multi ? 'grid gap-3 @xl:grid-cols-2' : undefined}>
            {evidence.images.map((image, index) => <EvidenceImage key={index} {...image} compact={compact && !multi} />)}
          </div>}
    </div>
    {children}
    {!!evidence?.images.length && <details className="col-span-full" onToggle={event => setDetails(event.currentTarget.open)}>
      <summary className="cursor-pointer py-1 text-xs font-medium text-indigo-700">查看完整证据与原始回复</summary>
      {details && original}
    </details>}
  </div>;
}

function EvidenceImage({src, alt, caption, compact}: PreviewImage & {compact?: boolean}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [zoom, setZoom] = useState(false);
  return <>
    <button type="button" className="flex w-full min-w-0 cursor-zoom-in flex-col overflow-hidden rounded-lg border border-slate-200 bg-slate-50 hover:border-indigo-400"
      aria-label={'放大查看' + (caption || alt)} onClick={() => {setOpen(true); setZoom(false); dialog.current?.showModal();}}>
      <span className="flex w-full items-center justify-between gap-2 bg-white px-2.5 py-1 text-left font-medium text-slate-800">
        <span className="min-w-0 [overflow-wrap:anywhere]">{caption || alt}</span>
        <span className="shrink-0 rounded-md bg-indigo-50 px-2 py-1 text-xs text-indigo-700">放大查看</span>
      </span>
      <img alt={alt} src={src} className={compact ? 'my-auto max-h-64 w-full object-contain' : 'my-auto max-h-[50vh] w-full object-contain'} />
    </button>
    <dialog ref={dialog} aria-label="样例图片预览" onClose={() => setOpen(false)}
      className="m-auto w-[94vw] max-w-none rounded-xl bg-white p-3 backdrop:bg-slate-950/65">
      {open && <>
        <div className="mb-2 flex items-center gap-3 text-sm">
          <span className="min-w-0 flex-1 truncate">{caption || alt}</span>
          <button type="button" className="shrink-0 rounded border px-3 py-1" onClick={() => setZoom(value => !value)}>{zoom ? '适应窗口' : '放大图片'}</button>
          <button type="button" className="shrink-0 rounded border px-3 py-1" onClick={() => dialog.current?.close()}>关闭</button>
        </div>
        <div className="max-h-[80vh] overflow-auto rounded-lg bg-slate-50">
          <img alt={alt} src={src} className={zoom ? 'w-[200%] max-w-none' : 'max-h-[80vh] w-full object-contain'} />
        </div>
      </>}
    </dialog>
  </>;
}
