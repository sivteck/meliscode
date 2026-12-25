import "./initializeI18n";
import { getMessages, mSource, type M, type Msg } from "gt-react";

import { DEFAULT_LOCALE } from "./locales";

export type MessageResolver = M;

/** `T` as a constant table holds it: its `label` is still a `msg()` message for `m()` to resolve. */
export type Unresolved<T> = T extends unknown
  ? Omit<T, "label"> & { readonly label: string | Msg }
  : never;

let activeLocale = DEFAULT_LOCALE;
let activeMessages: M = mSource;

/** The runtime calls this once the locale's catalog is loaded, before React renders it. */
export function setActiveLocale(locale: string): void {
  activeLocale = locale;
  if (locale === DEFAULT_LOCALE) {
    activeMessages = mSource;
    return;
  }
  void getMessages().then(
    (resolved) => {
      if (activeLocale === locale) activeMessages = resolved;
    },
    () => {
      if (activeLocale === locale) activeMessages = mSource;
    },
  );
}

/** The UI language for Intl formatting outside React; components use GT's `useLocale()`. */
export function getActiveLocale(): string {
  return activeLocale;
}

/**
 * Resolves a `msg()` message in the language on screen, at call time. For code outside React
 * (toasts, stores, announcements). Components use `useMessages()` so they re-render on a switch;
 * text set outside React is set again in a GT `onLocaleChange()` listener.
 * English when no I18nProvider is mounted, which is also all a unit test without one gets.
 */
export const m = ((message, values) => activeMessages(message, values)) as M;
