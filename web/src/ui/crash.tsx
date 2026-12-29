import { Component, type ReactNode } from "react";

// Catches an error while its children are drawn, and says so in their place. Without it the page goes blank.
export class Crash extends Component<{ title: string; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError = () => ({ failed: true });
  override render() {
    return this.state.failed
      ? <div className="msg" role="alert"><h3>{this.props.title}</h3><p>The board may have been updated. Load the page again to get the new version.</p><button className="btn" onClick={() => location.reload()}>Load again</button></div>
      : this.props.children;
  }
}
