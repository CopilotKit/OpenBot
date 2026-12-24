import { Component, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { MermaidDiagram } from "@/components/artifacts/kinds/diagram";
import { BookingCalendar } from "@/components/onboarding/booking-calendar";

/**
 * The two screens that read a colour token back off a one-pixel canvas, for
 * canvas-colour-read.test.tsx to bundle and load in a real browser.
 *
 *   ?show=calendar   onboarding's booking calendar
 *   ?show=diagram    a Mermaid flowchart, as an artifact draws it
 *   ?theme=dark      the dark theme
 *
 * A throw while drawing lands on the error screen below, standing in for the app's own.
 */
const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark")
  document.documentElement.classList.add("dark");

class ErrorScreen extends Component<
  { children: ReactNode },
  { error?: string }
> {
  state: { error?: string } = {};
  static getDerivedStateFromError(error: unknown) {
    return { error: String(error) };
  }
  render() {
    return this.state.error ? (
      <p data-error-screen="">Something went wrong: {this.state.error}</p>
    ) : (
      this.props.children
    );
  }
}

const FLOWCHART = `flowchart LR
  A[Order received] --> B{Credit check}
  B -->|Pass| C[Ship]
  B -->|Fail| D[Hold]`;

const root = document.getElementById("root");
if (!root) throw new Error("no root");
createRoot(root).render(
  <div className="min-h-screen bg-background p-6 text-foreground">
    <ErrorScreen>
      {params.get("show") === "diagram" ? (
        <div className="mx-auto max-w-2xl rounded-2xl border border-border bg-card p-4">
          <MermaidDiagram source={FLOWCHART} />
        </div>
      ) : (
        <BookingCalendar
          onBooked={() => {}}
          onFailed={() => {
            document.body.dataset.calendarFailed = "";
          }}
          place="onboarding"
        />
      )}
    </ErrorScreen>
  </div>,
);
