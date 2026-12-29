import { useEffect, useRef, useState } from "react";
import "./App.css";

const API_URL = import.meta.env.VITE_API_URL || "http://localhost:3001";
let nextId = 1;

const VOICE_ERRORS = {
  "not-allowed": "Microphone access was blocked. Allow it in the browser's site settings.",
  "service-not-allowed": "Microphone access was blocked. Allow it in the browser's site settings.",
  "no-speech": "I did not hear anything. Try again.",
  "audio-capture": "No microphone was found.",
  network: "Voice input needs an internet connection.",
};

// Browser speech recognition (Chrome and Edge). The words are put in the input
// box for you to check; nothing is sent until you press Send. The browser
// reports the whole phrase so far each time, so the box is replaced, not added to.
function useVoiceInput({ onStart, onText }) {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const [listening, setListening] = useState(false);
  const [error, setError] = useState("");
  const recognitionRef = useRef(null);

  useEffect(() => () => recognitionRef.current?.abort(), []);

  function toggle() {
    if (!Recognition) return;
    if (listening) {
      recognitionRef.current?.stop();
      return;
    }
    const recognition = new Recognition();
    recognition.lang = navigator.language || "en-US";
    recognition.interimResults = true; // show words while you speak
    recognition.continuous = false;
    recognition.onresult = (event) => {
      const text = Array.from(event.results)
        .map((result) => result[0].transcript)
        .join(" ")
        .trim();
      if (text) onText(text);
    };
    recognition.onerror = (event) =>
      setError(VOICE_ERRORS[event.error] || `Voice input failed (${event.error}).`);
    recognition.onend = () => setListening(false);
    recognitionRef.current = recognition;
    setError("");
    onStart();
    try {
      recognition.start();
      setListening(true);
    } catch {
      setListening(false);
    }
  }

  return { supported: Boolean(Recognition), listening, error, toggle };
}

async function api(path, body) {
  const res = await fetch(`${API_URL}${path}`, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Server responded with ${res.status}`);
  return data;
}

function Trace({ trace }) {
  if (!trace?.length) return null;
  return (
    <details className="trace">
      <summary>Action trace ({trace.length})</summary>
      {trace.map((entry) => (
        <div key={entry.id} className="trace-row">
          <div>
            Proposed: <code>{entry.proposed.tool}({JSON.stringify(entry.proposed.args)})</code>
          </div>
          <div className={`status ${entry.result.status}`}>Result: {entry.result.status}</div>
          <pre>{entry.result.output}</pre>
        </div>
      ))}
    </details>
  );
}

// Shows **bold** text as bold instead of with asterisks.
function RichText({ text }) {
  return text.split("**").map((part, index) =>
    index % 2 === 1 ? <strong key={index}>{part}</strong> : part
  );
}

export default function App() {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [conversationId, setConversationId] = useState(null);
  const [tasks, setTasks] = useState({ state: "loading", items: [], error: "" });
  const endRef = useRef(null);
  const dictationBase = useRef("");
  const voice = useVoiceInput({
    onStart: () => {
      dictationBase.current = input.trim();
    },
    onText: (text) =>
      setInput(dictationBase.current ? `${dictationBase.current} ${text}` : text),
  });

  async function loadTasks() {
    try {
      const data = await api("/tasks");
      setTasks({ state: "ready", items: data.tasks, error: "" });
    } catch (error) {
      setTasks({ state: "error", items: [], error: error.message });
    }
  }

  useEffect(() => {
    loadTasks();
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, busy]);

  function addError(error) {
    setMessages((all) => [...all, { id: nextId++, role: "error", text: error.message }]);
  }

  function addRelay(data) {
    setConversationId(data.conversationId);
    setMessages((all) => [
      ...all,
      { id: nextId++, role: "relay", text: data.reply, trace: data.trace, plan: data.plan ?? null },
    ]);
    loadTasks();
  }

  async function send(event) {
    event.preventDefault();
    const text = input.trim();
    if (!text || busy) return;
    setInput("");
    setBusy(true);
    setMessages((all) => [
      // a new message cancels any plan still waiting on the server
      ...all.map((m) => (m.plan && !m.planStatus ? { ...m, planStatus: "cancelled" } : m)),
      { id: nextId++, role: "user", text },
    ]);
    try {
      addRelay(await api("/chat", { message: text, conversationId }));
    } catch (error) {
      addError(error);
    } finally {
      setBusy(false);
    }
  }

  async function decide(messageId, planId, approved) {
    setBusy(true);
    setMessages((all) =>
      all.map((m) =>
        m.id === messageId ? { ...m, planStatus: approved ? "approved" : "rejected" } : m
      )
    );
    try {
      addRelay(await api("/chat/confirm", { planId, approved }));
    } catch (error) {
      addError(error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="app">
      <header>
        <h1>Relay</h1>
        <p>Conversational AI action coordinator</p>
      </header>
      <main className="layout">
        <section className="chat">
          <div className="messages">
            {messages.length === 0 && (
              <p className="empty">
                Try: Help me prepare for my presentation on 2026-12-07 and save a task for it
              </p>
            )}
            {messages.map((msg) => (
              <div key={msg.id} className={`bubble ${msg.role}`}>
                <div className="text">
                  {msg.plan
                    ? "I need your approval before changing anything. Nothing has been changed yet."
                    : <RichText text={msg.text} />}
                </div>
                {msg.plan && (
                  <div className="plan">
                    <strong>Waiting for your approval</strong>
                    <ul>
                      {msg.plan.actions.map((action) => (
                        <li key={action.id}>{action.summary}</li>
                      ))}
                    </ul>
                    {msg.planStatus ? (
                      <em>{msg.planStatus}</em>
                    ) : (
                      <div className="buttons">
                        <button disabled={busy} onClick={() => decide(msg.id, msg.plan.planId, true)}>
                          Approve
                        </button>
                        <button
                          className="secondary"
                          disabled={busy}
                          onClick={() => decide(msg.id, msg.plan.planId, false)}
                        >
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                )}
                <Trace trace={msg.trace} />
              </div>
            ))}
            {busy && <div className="bubble relay loading">Relay is working...</div>}
            <div ref={endRef} />
          </div>
          <form onSubmit={send}>
            <input
              value={input}
              onChange={(event) => setInput(event.target.value)}
              placeholder="Ask Relay something..."
              disabled={busy}
            />
            {voice.supported && (
              <button
                type="button"
                className={`secondary mic${voice.listening ? " on" : ""}`}
                onClick={voice.toggle}
                disabled={busy}
              >
                {voice.listening ? "Stop" : "Speak"}
              </button>
            )}
            <button disabled={busy || !input.trim()}>Send</button>
          </form>
          {voice.error && <p className="error">{voice.error}</p>}
        </section>
        <aside className="tasks">
          <h2>Saved tasks</h2>
          {tasks.state === "loading" && <p className="empty">Loading...</p>}
          {tasks.state === "error" && <p className="error">{tasks.error}</p>}
          {tasks.state === "ready" && tasks.items.length === 0 && (
            <p className="empty">No tasks yet.</p>
          )}
          <ul>
            {tasks.items.map((task) => (
              <li key={task.id}>
                <strong>{task.title}</strong>
                <span>
                  {task.dueDate ? `due ${task.dueDate}` : "no due date"}, {task.priority}
                </span>
              </li>
            ))}
          </ul>
        </aside>
      </main>
    </div>
  );
}