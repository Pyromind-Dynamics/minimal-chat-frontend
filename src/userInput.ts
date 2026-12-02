import type { PendingUserInput, UserInputAnswer, UserInputQuestion, FieldCorrection } from './types.ts';

export type AnswerDraft = { kind: 'option' | 'text'; value: string; corrections?: FieldCorrection[] };

export function answeredUserInput(details: unknown) {
  if (typeof details !== 'object' || details === null || !('user_input' in details)) return;
  const input = details.user_input;
  if (typeof input !== 'object' || input === null || !('status' in input) || input.status !== 'answered'
    || !('questions' in input) || !Array.isArray(input.questions)
    || !('answers' in input) || !Array.isArray(input.answers)) return;
  return { ...input, questions: input.questions as UserInputQuestion[], answers: input.answers as UserInputAnswer[] };
}

export function recommendedUserInputDrafts(
  request: PendingUserInput,
): Record<string, AnswerDraft> {
  const drafts: Record<string, AnswerDraft> = {};
  for (const question of request.questions) {
    if (question.review_fields) continue;
    const recommended = question.options.filter((option) =>
      /(?:^|[（(【[\s:：—-])(?:推荐|recommended)(?=$|[）)】\]\s:：·—-])/iu.test(option.label),
    );
    if (recommended.length === 1) {
      drafts[question.id] = { kind: 'option', value: recommended[0].id };
    }
  }
  return drafts;
}

export function buildUserInputAnswers(
  request: PendingUserInput,
  drafts: Record<string, AnswerDraft>,
): UserInputAnswer[] | null {
  const answers: UserInputAnswer[] = [];
  for (const question of request.questions) {
    const draft = drafts[question.id];
    if (!draft) return null;
    if (draft.kind === 'option') {
      if (!question.options.some((option) => option.id === draft.value)) return null;
      if (question.review_fields && draft.value === 'incorrect') {
        const corrections = draft.corrections ?? [];
        if (!corrections.length || corrections.some(c => !c.feedback.trim() ||
          !question.review_fields?.find(f => f.id === c.field_id)?.levels.includes(c.expected_level))) return null;
        answers.push({question_id: question.id, option_id: draft.value, corrections});
      } else {
        answers.push({ question_id: question.id, option_id: draft.value });
      }
    } else {
      const text = draft.value.trim();
      if (question.review_fields || !text) return null;
      answers.push({ question_id: question.id, text });
    }
  }
  return answers;
}

export function reviewSubmission(request: PendingUserInput, drafts: Record<string, AnswerDraft>) {
  const action = request.questions.at(-1);
  if (!action?.submit_if_all) {
    return { questions: request.questions, answers: buildUserInputAnswers(request, drafts), label: '提交全部答案', showSummary: false };
  }
  const questions = request.questions.slice(0, -1);
  const answers = buildUserInputAnswers({ ...request, questions }, drafts);
  const approved = !!answers && answers.every(a => a.option_id === action.submit_if_all);
  const option = action.options[approved ? 0 : 1];
  return { questions, answers: answers && [...answers, { question_id: action.id, option_id: option.id }],
    label: option.label, showSummary: approved };
}
