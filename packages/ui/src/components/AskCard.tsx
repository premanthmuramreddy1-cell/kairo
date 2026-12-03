import { useState } from 'react';

// All of Kairo's missing questions in one card; answers go back as one message.
export function AskCard({ questions, onAnswer }: { questions: string[]; onAnswer: (text: string) => Promise<boolean> }) {
  const [answers, setAnswers] = useState<string[]>(questions.map(() => ''));
  const ready = answers.some((a) => a.trim());
  return (
    <form
      className="ask-card"
      onSubmit={(e) => {
        e.preventDefault();
        onAnswer(questions.map((q, i) => `${q} ${answers[i].trim() || '(skip)'}`).join('\n'));
      }}
    >
      {questions.map((q, i) => (
        <label key={i}>
          <span>{q}</span>
          <input value={answers[i]} onChange={(e) => setAnswers((a) => a.map((x, j) => (j === i ? e.target.value : x)))} />
        </label>
      ))}
      <button type="submit" className="primary" disabled={!ready}>Send answers</button>
    </form>
  );
}
