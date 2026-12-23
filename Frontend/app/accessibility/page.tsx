import Link from "next/link";
import { ArrowLeft } from "lucide-react";

export const metadata = {
  title: "Accessibility",
};

/**
 * Accessibility statement. Deliberately describes what the product does and
 * how to reach us, and makes no conformance claim (no "WCAG 2.x AA
 * compliant"): that needs an audit we have not published.
 */
export default function AccessibilityPage() {
  return (
    <main className="min-h-screen bg-slate-50 transition-colors duration-300 dark:bg-slate-950">
      <div className="mx-auto max-w-3xl px-6 py-12 sm:px-8">
        <Link
          href="/login"
          className="mb-8 inline-flex items-center gap-1.5 text-sm font-medium text-teal-600 transition hover:text-teal-700 dark:text-teal-400 dark:hover:text-teal-300"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Sign In
        </Link>

        <article className="rounded-2xl border border-slate-200 bg-white p-8 shadow-sm dark:border-slate-800 dark:bg-slate-900 sm:p-10">
          <h1 className="text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
            Accessibility
          </h1>
          <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
            Last updated: December 22, 2026
          </p>

          <div className="mt-8 space-y-8 text-sm leading-7 text-slate-600 dark:text-slate-300">
            <section>
              <h2 className="mb-2 text-lg font-semibold text-slate-900 dark:text-white">
                Our commitment
              </h2>
              <p>
                Zoiko Mail should work for everyone who relies on it, whatever
                the device, browser or assistive technology they use. We treat
                accessibility as part of building the product, not as a separate
                project, and we keep improving it as we learn where people run
                into difficulty.
              </p>
            </section>

            <section>
              <h2 className="mb-2 text-lg font-semibold text-slate-900 dark:text-white">
                What we build in
              </h2>
              <ul className="list-inside list-disc space-y-1.5">
                <li>
                  <span className="font-medium text-slate-700 dark:text-slate-200">
                    Keyboard access:
                  </span>{" "}
                  sign-in, navigation and the main mail actions can be reached
                  and used with a keyboard, with a visible focus indicator.
                </li>
                <li>
                  <span className="font-medium text-slate-700 dark:text-slate-200">
                    Screen readers:
                  </span>{" "}
                  form fields carry labels, errors are tied to the field they
                  describe, and status changes such as sign-in errors are
                  announced.
                </li>
                <li>
                  <span className="font-medium text-slate-700 dark:text-slate-200">
                    Light, dark and system themes:
                  </span>{" "}
                  choose the appearance that is easiest to read, or follow your
                  device setting. The theme switcher is on the sign-in screen.
                </li>
                <li>
                  <span className="font-medium text-slate-700 dark:text-slate-200">
                    Zoom and resizing:
                  </span>{" "}
                  layouts adapt from phones to large displays and stay usable
                  when the browser is zoomed.
                </li>
                <li>
                  <span className="font-medium text-slate-700 dark:text-slate-200">
                    Readable text:
                  </span>{" "}
                  we choose type sizes and colours with contrast in mind in both
                  themes.
                </li>
              </ul>
            </section>

            <section>
              <h2 className="mb-2 text-lg font-semibold text-slate-900 dark:text-white">
                Known limitations
              </h2>
              <p>
                Some areas are still being improved, and content that comes from
                outside Zoiko Mail, such as the body of an email someone sends
                you or an attached document, may not be accessible in the way it
                was written. If something gets in your way, please tell us so we
                can prioritise it.
              </p>
            </section>

            <section>
              <h2 className="mb-2 text-lg font-semibold text-slate-900 dark:text-white">
                Feedback and help
              </h2>
              <p>
                If you have trouble using any part of Zoiko Mail, or need
                information in a different format, contact us at{" "}
                <a
                  href="mailto:support@zoikomail.com?subject=Accessibility"
                  className="font-medium text-teal-600 hover:underline dark:text-teal-400"
                >
                  support@zoikomail.com
                </a>
                . Tell us the page you were on, what you were trying to do and
                the browser or assistive technology you use, and we will get
                back to you.
              </p>
            </section>
          </div>
        </article>
      </div>
    </main>
  );
}
