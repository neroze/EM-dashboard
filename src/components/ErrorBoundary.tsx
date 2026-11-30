// One board crashing while rendering must not blank the whole window: show
// what went wrong in its place (header and navigation stay usable), log it to
// <data>/ui-errors.log through the backend, and let the viewer try again.
import { Component, type ReactNode } from 'react';
import { api } from '../api.ts';

export class ErrorBoundary extends Component<{ view: string; children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    void api.reportUiError(this.props.view, String(error?.message ?? error), `${error?.stack ?? ''}\n--- component stack ---${info.componentStack ?? ''}`).catch(() => {});
  }
  componentDidUpdate(prev: { view: string }) {
    if (prev.view !== this.props.view && this.state.error) this.setState({ error: null }); // another board: start clean
  }
  render() {
    const e = this.state.error;
    if (!e) return this.props.children;
    return (
      <div className="empty">
        <p><b>This board hit an error and could not be shown.</b></p>
        <p className="muted small" style={{ userSelect: 'text' }}>{String(e.message ?? e)}</p>
        <button type="button" onClick={() => this.setState({ error: null })}>Try again</button>
      </div>
    );
  }
}
