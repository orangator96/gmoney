import { Component, type ErrorInfo, type ReactNode } from "react";
import { restartAtHome } from "./route.ts";

/**
 * Catches an error while drawing the app, so a bug shows what broke and a way back instead of an empty page that
 * stays blank (React drops everything it drew when a render throws and nothing catches it).
 */
export class Crashed extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: unknown) {
    // Anything can be thrown; a falsy one would otherwise redraw what just failed.
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error("gmoney: the screen failed to draw", error, info.componentStack);
  }

  render() {
    const e = this.state.error;
    if (!e) return this.props.children;
    return (
      <main className="crashed" role="alert">
        <img src="/glen-puzzled.svg" alt="Glen the gator looking puzzled" width={120} />
        <h1>This screen ran into a problem</h1>
        <p>Everything you saved is safe. Reloading usually brings it back.</p>
        <button className="primary" onClick={restartAtHome}>
          Reload
        </button>
        <details>
          <summary>What went wrong</summary>
          <pre>{`${e.name}: ${e.message}${e.stack ? `\n\n${e.stack}` : ""}`}</pre>
        </details>
      </main>
    );
  }
}
