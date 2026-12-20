// The quiz on a note's page: one multiple-choice question at a time. Questions
// come pre-rendered (lib/notes.ts) in the element's data-quiz attribute.
import type { QuizQuestion } from './notes';

const CHOICE = 'block w-full text-left rounded-sm border px-3 py-2 text-sm transition-colors duration-100';
const IDLE = 'border-gray-300 hover:border-orange-400 hover:bg-orange-50 cursor-pointer';
const RIGHT = 'border-green-500 bg-green-50';
const WRONG = 'border-red-400 bg-red-50';
const FADED = 'border-gray-200 text-gray-400';
const BUTTON = 'rounded-sm bg-orange-200 px-3 py-1 text-sm font-medium hover:bg-orange-300 transition-colors duration-100 cursor-pointer';

export function mountQuiz(el: HTMLElement) {
  const questions: QuizQuestion[] = JSON.parse(el.dataset.quiz ?? '[]');
  if (!questions.length) return;
  let index = 0;
  let score = 0;

  const show = () => {
    const q = questions[index];
    el.innerHTML = `
      <p class="text-xs text-gray-400 mb-2">question ${index + 1} of ${questions.length}</p>
      <p class="font-medium mb-4">${q.prompt}</p>
      <div class="flex flex-col gap-2">${q.choices.map((c, i) =>
        `<button type="button" data-choice="${i}" class="${CHOICE} ${IDLE}"><span class="text-gray-400 mr-2">${String.fromCharCode(97 + i)}.</span>${c}</button>`).join('')}
      </div>
      <div data-after class="mt-4"></div>`;
    el.querySelectorAll<HTMLButtonElement>('[data-choice]').forEach((btn) =>
      btn.addEventListener('click', () => answer(Number(btn.dataset.choice))));
  };

  const answer = (picked: number) => {
    const q = questions[index];
    const right = picked === q.answer;
    if (right) score++;
    el.querySelectorAll<HTMLButtonElement>('[data-choice]').forEach((btn, i) => {
      btn.disabled = true;
      btn.className = `${CHOICE} ${i === q.answer ? RIGHT : i === picked ? WRONG : FADED}`;
    });
    const last = index === questions.length - 1;
    el.querySelector('[data-after]')!.innerHTML = `
      <p class="text-sm font-medium ${right ? 'text-green-700' : 'text-red-600'}">${right ? 'correct!' : 'not quite.'}</p>
      ${q.explanation ? `<div class="prose prose-sm prose-gray max-w-none text-gray-600 mt-1">${q.explanation}</div>` : ''}
      <button type="button" data-next class="${BUTTON} mt-4">${last ? 'see score' : 'next →'}</button>`;
    el.querySelector<HTMLButtonElement>('[data-next]')!.addEventListener('click', () => {
      if (last) done();
      else { index++; show(); }
    });
  };

  const done = () => {
    const perfect = score === questions.length;
    el.innerHTML = `
      <p class="text-lg font-medium">${score} / ${questions.length}${perfect ? ' 🎉' : ''}</p>
      <p class="text-sm text-gray-500 mt-1">${perfect ? 'perfect score.' : score / questions.length >= 0.5 ? 'not bad. try again?' : 'maybe reread the summary?'}</p>
      <button type="button" data-restart class="${BUTTON} mt-4">try again</button>`;
    el.querySelector<HTMLButtonElement>('[data-restart]')!.addEventListener('click', () => {
      index = 0;
      score = 0;
      show();
    });
  };

  show();
}
