import { useRef, useState } from 'react';
import { Send, ShieldCheck, Terminal } from 'lucide-react';
import { getErrorMessage } from '../shared/errors';
import { api } from '../lib/api';

interface DecisionAssistantViewProps {
  operatorAuthenticated: boolean;
  onRequireAuth: () => void;
}

interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  isError?: boolean;
  mode?: 'gemini' | 'algorithm_fallback';
  modelName?: string;
  latencyMs?: number;
  toolsUsed?: Array<{
    toolName: string;
    inputSummary: string;
    outputSummary: string;
    durationMs: number;
  }>;
  errorNotice?: string;
}

const MAX_QUESTION_CHARS = 1500;
const MAX_HISTORY_TURNS = 8;
const MAX_HISTORY_ITEM_CHARS = 1800;

function compactHistoryTurn(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= MAX_HISTORY_ITEM_CHARS) return trimmed;
  return `${trimmed.slice(0, MAX_HISTORY_ITEM_CHARS - 20)}... [truncated]`;
}

const SAMPLE_QUESTIONS = [
  'Which hospital is most likely to face a shortage?',
  'Which medicines are likely to expire within 30 days?',
  'Which hospital can safely provide surplus Insulin Glargine?',
  'What happens if demand increases by 40 percent?',
  'Which medicines should we purchase today?',
  'Analyze the entire healthcare network and generate an action plan.',
];

export function DecisionAssistantView({
  operatorAuthenticated,
  onRequireAuth,
}: DecisionAssistantViewProps) {
  const [messages, setMessages] = useState<ChatTurn[]>([
    {
      id: 'welcome',
      role: 'assistant',
      content:
        'Ask any operational question about the simulated Hyderabad district medicine supply network. I invoke real backend forecasting, FEFO expiry, redistribution, procurement, and Digital Twin simulation tools before answering. Clinical diagnosis or treatment advice is never provided.',
    },
  ]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);

  const sendQuestion = async (q: string) => {
    const trimmed = q.trim();
    if (!trimmed || sendingRef.current) return;
    if (!operatorAuthenticated) {
      onRequireAuth();
      return;
    }

    const boundedQuestion =
      trimmed.length > MAX_QUESTION_CHARS ? trimmed.slice(0, MAX_QUESTION_CHARS) : trimmed;

    // Build prior conversation history BEFORE appending the new turn (avoids duplicating the question
    // and compacts long AI responses so history stays concise and always passes backend validation).
    const apiHistory = messages
      .filter((m) => m.id !== 'welcome' && !m.isError)
      .slice(-MAX_HISTORY_TURNS)
      .map((m) => ({
        role: m.role,
        content: compactHistoryTurn(m.content),
      }));

    const userMsg: ChatTurn = {
      id: `u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      role: 'user',
      content: boundedQuestion,
    };
    sendingRef.current = true;
    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setSending(true);

    try {
      const res = await api.chatAssistant(boundedQuestion, apiHistory);
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          role: 'assistant',
          content: res.reply,
          mode: res.mode,
          modelName: res.modelName,
          latencyMs: res.latencyMs,
          toolsUsed: res.toolsUsed,
          errorNotice: res.errorNotice,
        },
      ]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          role: 'assistant',
          isError: true,
          content: `Request failed: ${getErrorMessage(err, 'Unknown error')}`,
        },
      ]);
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-5 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            AI Decision Assistant
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Gemini-powered conversational supply-chain analyst with live access to forecasting, FEFO expiry, surplus discovery, and isolated simulation tools
          </p>
        </div>
        {!operatorAuthenticated && (
          <button
            type="button"
            onClick={onRequireAuth}
            className="px-3.5 py-2 text-xs font-medium rounded-lg border border-teal-600 text-teal-700 dark:text-teal-400 hover:bg-teal-50 dark:hover:bg-teal-950/30 flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
            Sign In to Query Assistant
          </button>
        )}
      </div>

      {/* Quick Prompts */}
      <div className="flex flex-wrap gap-2" role="group" aria-label="Sample supply-chain questions">
        {SAMPLE_QUESTIONS.map((q) => (
          <button
            type="button"
            key={q}
            disabled={sending}
            onClick={() => void sendQuestion(q)}
            className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111B2E] text-slate-700 dark:text-slate-300 hover:border-teal-500 hover:text-teal-700 dark:hover:text-teal-400 transition-colors cursor-pointer text-left"
          >
            {q}
          </button>
        ))}
      </div>

      {/* Conversation Surface */}
      <div className="rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800 flex flex-col h-[540px]">
        <div
          className="flex-1 overflow-y-auto p-5 space-y-4"
          role="log"
          aria-live="polite"
          aria-label="AI Decision Assistant conversation"
        >
          {messages.map((m) => (
            <div key={m.id} className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}>
              <div
                className={`max-w-3xl rounded-xl px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap ${
                  m.role === 'user'
                    ? 'bg-[#0B162C] text-white'
                    : 'bg-slate-50 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200'
                }`}
              >
                {m.content}

                {m.errorNotice && (
                  <div className="mt-2 pt-2 border-t border-amber-200 dark:border-amber-900/60 text-xs text-amber-700 dark:text-amber-400">
                    {m.errorNotice}
                  </div>
                )}

                {m.toolsUsed && m.toolsUsed.length > 0 && (
                  <div className="mt-3 pt-2.5 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
                    <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 flex items-center gap-1.5">
                      <Terminal className="w-3 h-3 text-teal-600" aria-hidden="true" />
                      Backend Tools Invoked ({m.toolsUsed.length}) ·{' '}
                      {m.mode === 'gemini' ? `Gemini ${m.modelName}` : 'Algorithm-Only Fallback'} ·{' '}
                      <span className="font-mono">{m.latencyMs}ms</span>
                    </div>
                    {m.toolsUsed.map((t, idx) => (
                      <div
                        key={idx}
                        className="text-[11px] font-mono text-slate-600 dark:text-slate-400 bg-white dark:bg-[#0B1220] px-2.5 py-1.5 rounded border border-slate-200/80 dark:border-slate-800"
                      >
                        <span className="text-teal-700 dark:text-teal-400 font-semibold">{t.toolName}</span>(
                        {t.inputSummary}) → {t.outputSummary} [{t.durationMs}ms]
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}
          {sending && (
            <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">
              Executing backend tools and synthesizing evidence...
            </div>
          )}
        </div>

        {/* Input Form */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendQuestion(input);
          }}
          className="p-3 border-t border-slate-200 dark:border-slate-800 flex items-center gap-2"
        >
          <label htmlFor="assistant-question-input" className="sr-only">
            Ask a supply-chain operational question
          </label>
          <input
            id="assistant-question-input"
            type="text"
            maxLength={MAX_QUESTION_CHARS}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask about shortages, donor surplus, expiry risk, procurement, or what-if demand surges..."
            className="flex-1 px-3.5 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
          />
          <button
            type="submit"
            disabled={sending || !input.trim()}
            className="px-4 py-2 text-sm font-medium rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <Send className="w-4 h-4" aria-hidden="true" />
            Ask
          </button>
        </form>
      </div>
    </div>
  );
}
