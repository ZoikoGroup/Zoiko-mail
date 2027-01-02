"use client";

import { Component, type ReactNode } from "react";
import { used } from "./api";
import s from "./public-alet.module.css";
import { t } from "./text";

/** What a page shows in place of a chat that should be there and could not start. */
export function HelpLink() {
  return (
    <div className={s.root}>
      <a className={s.helpLink} href="/help" data-alet-fallback>
        {t.helpLink}
      </a>
    </div>
  );
}

/** Keeps a chat that fails to load or run from taking the page with it. */
export class ChatBoundary extends Component<{ children: ReactNode; instead?: ReactNode; onFail?: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    used("widget_error");
    this.props.onFail?.();
  }
  render() {
    return this.state.failed ? (this.props.instead ?? null) : this.props.children;
  }
}
