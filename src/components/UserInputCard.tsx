import { useRef, useState } from 'react';
import type { PendingUserInput, RespondToUserInput, ReadInputHtml, ReadInputMedia, UserInputQuestion } from '../types';
import { InputPresentation } from './InputPresentation';
import { ReviewEvidence, ReviewSamples } from './ReviewSamples';
import { ReviewStandards } from './ReviewStandards';
import { buildUserInputAnswers, reviewSubmission, recommendedUserInputDrafts, type AnswerDraft, type ReviewStep } from '../userInput';

export function UserInputCard({ request, conversationId, onRespond, readMedia, readHtml }: {
  request: PendingUserInput;
  conversationId?: string | null;
  onRespond: RespondToUserInput;
  readHtml?: ReadInputHtml; readMedia?: ReadInputMedia;
}) {
  const draftKey = request.questions.some(q => q.review_fields) ? `review-draft:${conversationId}:${request.request_id}` : null;
  const [drafts, setDrafts] = useState<Record<string, AnswerDraft>>(() => {
    try { return draftKey ? JSON.parse(sessionStorage.getItem(draftKey) || '{}') ?? {} : {}; }
    catch { return {}; }
  });
  const [submitting, setSubmitting] = useState<'answered' | 'cancelled' | null>(null);
  const [error, setError] = useState('');
  const [step, setStep] = useState<ReviewStep>('standards');
  const form = useRef<HTMLFormElement>(null);
  const feedback = useRef<HTMLTextAreaElement>(null);
  const textDrafts = useRef<Record<string, string>>({});
  const lastCommand = useRef({ payload: '', id: '' });
  const busy = submitting !== null;
  const recommendedDrafts = recommendedUserInputDrafts(request);
  const recommendedCount = Object.keys(recommendedDrafts).length;
  const { questions, answers, label, action, canFreeze } = reviewSubmission(request, drafts, step);
  const standards = action && step === 'standards';
  const startReview = standards && !answers;
  const preview = request.presentation?.rubric_preview;
  const original = request.presentation && <InputPresentation presentation={request.presentation}
    requestId={request.request_id} readHtml={readHtml} readMedia={readMedia} />;
  const completed = new Set(questions.filter((question) =>
    buildUserInputAnswers({ ...request, questions: [question] }, drafts) !== null,
  ).map((question) => question.id));

  function changeStep(next: ReviewStep) {
    setStep(next);
    setError('');
    requestAnimationFrame(() => form.current?.scrollIntoView({block: 'start'}));
  }

  function updateDraft(id: string, value: AnswerDraft) {
    if (step === 'freeze') setStep('cases');
    if (value.kind === 'text') textDrafts.current[id] = value.value;
    const next = {...drafts, [id]: value};
    setDrafts(next);
    if (draftKey) {
      try { sessionStorage.setItem(draftKey, JSON.stringify(next)); }
      catch { setError('草稿仅保存在当前页面，刷新前请先提交。'); return; }
    }
    setError('');
  }

  async function submit(status: 'answered' | 'cancelled') {
    if (busy || (status === 'answered' && !answers)) return;
    const submittedAnswers = status === 'answered' ? answers! : [];
    const payload = JSON.stringify({ status, answers: submittedAnswers });
    if (lastCommand.current.payload !== payload) {
      lastCommand.current = { payload, id: crypto.randomUUID() };
    }
    setSubmitting(status);
    setError('');
    try {
      await onRespond(request.request_id, status, submittedAnswers, lastCommand.current.id);
      try { if (draftKey) sessionStorage.removeItem(draftKey); } catch { /* Storage may be disabled. */ }
    } catch (err) {
      setError(err instanceof Error ? err.message : '提交失败，请重试');
    } finally {
      setSubmitting(null);
    }
  }

  return (
    <form ref={form} aria-label="回答问题" aria-busy={busy} data-confirmation-id={request.request_id}
      className="relative my-5 min-w-0 rounded-2xl border border-slate-200 bg-white text-left text-sm text-slate-800 shadow-sm"
      onSubmit={(event) => {
        event.preventDefault();
        if (startReview) changeStep('cases');
        else void submit('answered');
      }}>
      {!standards && <div className="flex items-start gap-3 rounded-t-2xl border-b border-slate-100 bg-slate-50/70 px-5 py-4 sm:px-6">
        <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-100 text-indigo-600">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8v.5Z" />
            <path d="M10 9a2 2 0 0 1 4 .5c0 1.5-2 1.5-2 3M12 15h.01" />
          </svg>
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-semibold tracking-tight text-slate-900">{action ? '逐条复核打分' : request.presentation?.title || '需要你确认'}</h3>
          <p className="mt-1 text-xs leading-5 text-slate-500">{action ? '请判断分数是否合理。模型答错、扣分合理时，选“打分合理”。'
            : '回答后将继续相关任务。等待不会自动超时。'}</p>
        </div>
        <span role="status" aria-live="polite" className="shrink-0 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-xs tabular-nums text-slate-500">
          {`已回答 ${completed.size}/${questions.length}`}
        </span>
      </div>}
      {!action && original}
      {standards && (
        <section aria-label="评分标准反馈" className="min-w-0 space-y-3 px-3 py-3 sm:px-5">
          <ReviewSamples requestId={request.request_id} questions={questions} readHtml={readHtml}
            onRevise={() => feedback.current?.focus()}>
            {preview ? <ReviewStandards preview={preview} /> : original}
          </ReviewSamples>
          <ScoreDistribution questions={questions} />
          {preview && <details className="min-w-0 text-sm">
            <summary className="cursor-pointer font-medium text-slate-600">查看任务指令、评分原文与版本</summary>
            {original}
          </details>}
          <label className="block space-y-1.5">
            <span className="font-medium">修改评分标准（选填）</span>
            <span className="block text-xs leading-5 text-slate-500">如果标准不符合目标，可直接提交修改意见，无需逐条复核。</span>
            <textarea ref={feedback} rows={3} disabled={busy} value={drafts[action.id]?.value ?? ''}
              placeholder="说明需要调整的评分项、权重或判定规则…"
              onChange={e => updateDraft(action.id, {kind:'text', value:e.target.value})}
              className="block w-full resize-y rounded-xl border border-slate-200 p-3 leading-6 outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100" />
          </label>
        </section>
      )}
      {recommendedCount > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-5 py-3 sm:px-6">
          <button type="button" disabled={busy}
            onClick={() => {
              setDrafts((current) => ({ ...current, ...recommendedDrafts }));
              setError('');
            }}
            className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-medium text-indigo-700 transition hover:bg-indigo-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 disabled:opacity-50">
            一键选择推荐项
          </button>
          <span className="text-xs leading-5 text-slate-500">替换 {recommendedCount} 题的选择，其他回答保留；选后仍可修改。</span>
        </div>
      )}
      {!standards && <fieldset disabled={busy} className="min-w-0 space-y-6 px-5 py-5 sm:px-6">
        {questions.map((question, index) => {
          const draft = drafts[question.id];
          const freeText = question.options.length === 0 || draft?.kind === 'text';
          const update = (value: AnswerDraft) => updateDraft(question.id, value);
          const name = `${request.request_id}:${question.id}`;
          return (
            <fieldset key={question.id} className="min-w-0 space-y-2.5">
              <legend className="mb-3 w-full">
                <span className="flex items-start gap-2.5">
                  <span aria-hidden="true" className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${completed.has(question.id) ? 'bg-indigo-100 text-indigo-700' : 'bg-slate-100 text-slate-500'}`}>
                    {completed.has(question.id) ? '✓' : index + 1}
                  </span>
                  <span className="min-w-0 flex-1 break-words font-medium leading-6 text-slate-900"><span className="sr-only">问题 {index + 1}：</span>{question.review_fields ? `样例 ${index + 1} 的推荐得分合理吗？` : question.prompt}</span>
                  <span className="shrink-0 pt-1 text-[11px] text-slate-400">{question.review_fields ? '单选' : question.options.length ? '单选或自填' : '文字回答'}</span>
                </span>
              </legend>
              {(question.evidence || question.review_fields || question.overall_score != null) &&
                <ReviewEvidence compact requestId={request.request_id} question={question} readHtml={readHtml} />}
              {question.options.map((option) => {
                const selected = draft?.kind === 'option' && draft.value === option.id;
                return (
                  <label key={option.id} className={choiceClass(selected)}>
                    <input type="radio" name={name} checked={selected}
                      onChange={() => {
                        const first = question.review_fields?.[0];
                        update({ kind: 'option', value: option.id,
                          ...(option.id === 'incorrect' && first ? {corrections: [{
                            field_id: first.id, expected_level: '', feedback: '',
                          }]} : {}),
                        });
                      }}
                      className="mt-0.5 h-4 w-4 shrink-0 accent-indigo-600" />
                    <span className="min-w-0 break-words leading-5">
                      <span className="font-medium">{question.review_fields
                        ? reviewLabels[option.id] ?? option.label : option.label}</span>
                      {option.description && <span className="mt-1 block text-xs leading-5 text-slate-500">{option.description}</span>}
                    </span>
                  </label>
                );
              })}
              {!question.review_fields && question.options.length > 0 && (
                <label className={choiceClass(draft?.kind === 'text')}>
                  <input type="radio" name={name} checked={draft?.kind === 'text'}
                    onChange={() => update({ kind: 'text', value: textDrafts.current[question.id] ?? '' })}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-indigo-600" />
                  <span className="leading-5"><span className="font-medium">自填答案</span><span className="ml-2 text-xs text-slate-400">按你的实际情况填写</span></span>
                </label>
              )}
              {question.review_fields && draft?.value === 'incorrect' && (() => {
                const fields = question.review_fields;
                const changes = draft.corrections ?? [];
                const available = fields.filter(f => !changes.some(c => c.field_id === f.id));
                return <div className="space-y-2">
                  {changes.map((change, index) => {
                    const field = fields.find(f => f.id === change.field_id);
                    if (!field) return null;
                    const revise = (patch: Partial<typeof change>) => update({...draft,
                      corrections: changes.map((c, i) => i === index ? {...c, ...patch} : c)});
                    return <div key={index} className="grid gap-2 rounded-xl border border-slate-200 p-3">
                      <div className="flex flex-wrap items-center gap-3">
                        <label>调整哪一项 <select value={field.id} onChange={e => {
                          const selected = fields.find(f => f.id === e.target.value)!;
                          revise({field_id: selected.id, expected_level: '', feedback: ''});
                        }}>
                          {[field,...available].map(f => <option key={f.id} value={f.id}>{f.label}</option>)}
                        </select></label>
                        <label>你的评分 <select value={change.expected_level}
                          onChange={e => revise({expected_level: e.target.value})}>
                          <option value="" disabled>选择评分等级</option>
                          {field.levels.map(level => <option key={level} value={level}>{level}{level === field.machine_level ? '（原评分）' : ''}</option>)}
                        </select></label>
                        {changes.length > 1 && <button type="button" onClick={() =>
                          update({...draft, corrections: changes.filter((_, i) => i !== index)})}>移除该项</button>}
                      </div>
                      <textarea aria-label={field.label+'的纠正原因'} placeholder="哪里判错了？应该怎么判？"
                        value={change.feedback} onChange={e => revise({feedback: e.target.value})}
                        className="rounded border p-2" />
                    </div>;
                  })}
                  {available.length > 0 && <button type="button" className="text-indigo-700"
                    onClick={() => update({...draft, corrections: [...changes, {field_id: available[0].id,
                      expected_level: '', feedback: ''}]})}>再修正一个评分项</button>}
                </div>;
              })()}
              {freeText && <textarea aria-label={`问题 ${index + 1} 的自填答案`} rows={3}
                placeholder="在这里填写你的回答…"
                value={draft?.kind === 'text' ? draft.value : ''}
                onChange={(event) => update({ kind: 'text', value: event.target.value })}
                className="block w-full resize-y rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-3 leading-6 text-slate-800 outline-none transition focus:border-indigo-400 focus:bg-white focus:ring-3 focus:ring-indigo-100 disabled:opacity-60" />}
            </fieldset>
          );
        })}
      </fieldset>}
      {canFreeze && <label className="mx-5 mb-4 flex items-start gap-2 rounded-xl border border-indigo-200 bg-indigo-50 p-3 text-sm leading-6 sm:mx-6">
        <input type="checkbox" disabled={busy} checked={step === 'freeze'} className="mt-1 h-4 w-4 shrink-0 accent-indigo-600"
          onChange={e => setStep(e.target.checked ? 'freeze' : 'cases')} />
        <span>我确认本版评分标准符合任务目标，同意冻结并用于训练和评测。</span>
      </label>}
      <div className={`${action ? '' : 'sticky bottom-0 z-10'} rounded-b-2xl border-t border-slate-100 bg-white/95 px-5 py-4 backdrop-blur-sm sm:px-6`}>
        {error && <p role="alert" className="mb-3 break-words rounded-xl border border-red-100 bg-red-50 px-3.5 py-3 text-xs leading-5 text-red-700">{error}</p>}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button type="button" disabled={busy} onClick={() => void submit('cancelled')}
            className="rounded-lg px-3 py-2.5 text-xs text-slate-500 transition hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 disabled:opacity-50">
            {submitting === 'cancelled' ? '正在取消…' : request.task_run_id ? '取消提问' : '取消并暂停'}
          </button>
          {action && !standards && <button type="button" disabled={busy} onClick={() => changeStep('standards')}
            className="text-xs text-indigo-700 hover:underline">返回评分标准</button>}
          <div className="ml-auto flex flex-wrap items-center gap-3">
            {!standards && <span className={`text-xs ${answers ? 'text-indigo-600' : 'text-slate-500'}`}>
              {answers ? '已答完，可以继续' : canFreeze ? '请确认是否冻结' : `还差 ${questions.length - completed.size} 题`}
            </span>}
            <button type="submit" disabled={busy || (!answers && !startReview)}
              className="flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white shadow-sm transition hover:bg-indigo-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400 disabled:shadow-none">
              {submitting === 'answered' ? '提交中…' : label}<span aria-hidden="true">→</span>
            </button>
          </div>
        </div>
        <p className="mt-2 text-xs leading-5 text-slate-500">{request.task_run_id ? '回答或取消会更新这项待确认事项。' : '取消会停止本轮处理，已提交的后台任务仍会保留。'}</p>
      </div>
    </form>
  );
}

const reviewLabels: Record<string, string> = {
  correct: '打分合理',
  incorrect: '我想改分',
  needs_evidence: '证据不足，需要补充',
};

function ScoreDistribution({questions}: {questions: UserInputQuestion[]}) {
  const counts = new Map<number, number>();
  for (const {overall_score: score} of questions) {
    if (score == null) return null;
    counts.set(score, (counts.get(score) ?? 0) + 1);
  }
  return <section aria-label="复核样本得分分布" className="space-y-2 rounded-xl bg-slate-50 p-3">
    <h4 className="font-medium">复核样本得分分布 · {questions.length} 条</h4>
    <ul className="flex flex-wrap gap-2 text-xs tabular-nums">
      {[...counts].sort(([a], [b]) => a - b).map(([score, count]) =>
        <li key={score} className="rounded-md border border-slate-200 bg-white px-2 py-1.5">
          <strong>{(score * 100).toLocaleString('zh-CN', {maximumFractionDigits: 2})} 分</strong> · {count} 条
        </li>)}
    </ul>
    {counts.size === 1 && questions.length > 1 &&
      <p className="text-xs leading-5 text-amber-800">这批样本得分都相同。可以要求补充不同质量的对照示例，再决定是否采用这套规则。</p>}
  </section>;
}

function choiceClass(selected: boolean) {
  return `flex cursor-pointer items-start gap-3 rounded-xl border px-3.5 py-3 transition focus-within:ring-2 focus-within:ring-indigo-200 ${selected
    ? 'border-indigo-400 bg-indigo-50/60 ring-1 ring-indigo-100'
    : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'}`;
}
