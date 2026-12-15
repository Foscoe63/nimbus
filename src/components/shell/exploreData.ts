import { BookOpen, Code2, GraduationCap, Lightbulb, PenLine, Sparkles, ListChecks, type LucideIcon } from 'lucide-react'

export interface ExampleCategory {
  id: string
  label: string
  icon: LucideIcon
  examples: { title: string; prompt: string }[]
}

/** Starter prompts for the Explore page and the prompt-suggestion chips on the chat home. */
export const EXPLORE: ExampleCategory[] = [
  {
    id: 'write',
    label: 'Write',
    icon: PenLine,
    examples: [
      { title: 'Tighten a draft', prompt: 'I will paste a draft below. Tighten it: cut filler, keep my voice, and show the result with a short list of what you changed.\n\n' },
      { title: 'Write a polite follow-up', prompt: 'Write a short, friendly follow-up email to someone who has not replied to my last message after a week. Give me three tone options: warm, neutral, and direct.' },
      { title: 'Turn notes into a summary', prompt: 'Turn my rough notes into a clear one-page summary with headings and action items. Here are the notes:\n\n' },
      { title: 'Outline a blog post', prompt: 'Help me outline a blog post. Ask me three questions about the audience and the main point, then propose a structure with section headings.' }
    ]
  },
  {
    id: 'learn',
    label: 'Learn',
    icon: GraduationCap,
    examples: [
      { title: 'Explain it simply', prompt: 'Explain how public-key cryptography works as if I am smart but new to it. Use one analogy and one small example.' },
      { title: 'Quiz me', prompt: 'Quiz me on the basics of linear algebra. Ask one question at a time, wait for my answer, then tell me what I got right and wrong.' },
      { title: 'Compare two ideas', prompt: 'Compare processes and threads: what they are, how they differ, and when to choose each. End with a short table.' },
      { title: 'Build a study plan', prompt: 'Build me a four-week study plan to learn basic Spanish for travel, with about 30 minutes per day.' }
    ]
  },
  {
    id: 'code',
    label: 'Code',
    icon: Code2,
    examples: [
      { title: 'Debug an error', prompt: 'I am getting an error and I will paste the stack trace. Explain the most likely cause, how to confirm it, and how to fix it.\n\n' },
      { title: 'Write a script', prompt: 'Write a Python script that renames the files in a folder by their modified date (YYYY-MM-DD-name.ext), with a dry-run flag.' },
      { title: 'Review my code', prompt: 'Review the code I paste next. Point out bugs first, then readability and performance, and suggest concrete changes.\n\n' },
      { title: 'Explain a regex', prompt: 'Explain this regular expression piece by piece and give three strings that match and three that do not:\n\n' }
    ]
  },
  {
    id: 'analyze',
    label: 'Analyze',
    icon: Lightbulb,
    examples: [
      { title: 'Pros and cons', prompt: 'Help me decide between two options. Ask what matters to me, then lay out pros, cons and a recommendation.' },
      { title: 'Make sense of data', prompt: 'I will paste a small table of numbers. Describe the main patterns, anything unusual, and what I should check next.\n\n' },
      { title: 'Find the weak spots', prompt: 'Read my argument below and play devil\'s advocate: find the three weakest points and how I could strengthen them.\n\n' },
      { title: 'Summarize a long text', prompt: 'I will paste a long article. Give me a five-bullet summary, the key claim, and any claims that deserve a second look.\n\n' }
    ]
  },
  {
    id: 'plan',
    label: 'Plan',
    icon: ListChecks,
    examples: [
      { title: 'Plan my week', prompt: 'Help me plan my week. Ask for my fixed commitments and top three goals, then suggest a realistic schedule.' },
      { title: 'Trip itinerary', prompt: 'Plan a relaxed three-day trip. Ask where I am going and what I like, then give a day-by-day itinerary with backup options for rain.' },
      { title: 'Break down a project', prompt: 'Break a big project into milestones and small tasks. Ask what the project is, the deadline, and who is involved first.' },
      { title: 'Meal prep ideas', prompt: 'Give me a simple five-day meal plan with a shopping list, assuming about 30 minutes of cooking per day.' }
    ]
  },
  {
    id: 'brainstorm',
    label: 'Brainstorm',
    icon: Sparkles,
    examples: [
      { title: 'Name ideas', prompt: 'Brainstorm 15 names for a small side project. Ask me what it does first, then group the names by style (playful, serious, abstract).' },
      { title: 'Gift ideas', prompt: 'Help me find a thoughtful gift. Ask about the person and the budget, then suggest ten ideas ranked by how personal they feel.' },
      { title: 'Project ideas', prompt: 'Suggest weekend project ideas for learning a new programming language, from a one-hour warm-up to a full weekend build.' },
      { title: 'Rewrite from other angles', prompt: 'Take the idea I paste next and rewrite it from five different angles: the skeptic, the customer, the engineer, the investor and a ten-year-old.\n\n' }
    ]
  },
  {
    id: 'reading',
    label: 'Reading',
    icon: BookOpen,
    examples: [
      { title: 'Book recommendations', prompt: 'Recommend five books based on a few I will name. Explain in one sentence why each might suit me.' },
      { title: 'Discuss a chapter', prompt: 'Let us discuss a book chapter. I will paste a passage; ask me what stood out, then give your own reading and a counterpoint.\n\n' },
      { title: 'Glossary builder', prompt: 'Build a short glossary of the key terms in the text I paste, with plain-language definitions.\n\n' },
      { title: 'Speed-read guide', prompt: 'Show me how to skim a technical paper in ten minutes: which sections to read first and which questions to ask.' }
    ]
  }
]

/** Four rotating suggestions (changes daily). */
export function suggestionPrompts(count = 4): { title: string; prompt: string }[] {
  const day = Math.floor(Date.now() / 86400000)
  const all = EXPLORE.flatMap((c) => c.examples.map((e, i) => ({ ...e, k: (day * 7 + i * 3 + c.id.length) % 101 })))
  return all.sort((a, b) => a.k - b.k).slice(0, count)
}