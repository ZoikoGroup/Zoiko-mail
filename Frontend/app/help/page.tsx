import Link from "next/link";
import { ArrowLeft } from "lucide-react";

export const metadata = {
  title: "Help",
};

const TOPICS: { question: string; answer: React.ReactNode }[] = [
  {
    question: "I forgot my password",
    answer: (
      <>
        On the sign-in screen, choose <strong>Forgot password?</strong> and enter
        your account email. We will email you a code to set a new password. If
        the email does not arrive within a few minutes, check your spam folder.
      </>
    ),
  },
  {
    question: "Which sign-in page should I use?",
    answer: (
      <>
        The main sign-in page opens your mailbox in the Member workspace. You
        can sign in with your account email or your mailbox address, and it
        works only if your workspace administrator has given your mailbox
        Member access. Owners, administrators and Zoiko staff sign in to their
        console from the <strong>admin console</strong> sign-in, linked below
        the sign-in form.
      </>
    ),
  },
  {
    question: "I'm asked for a verification code from an authenticator app",
    answer: (
      <>
        Owner and administrator accounts can be protected with two-step
        verification. Open your authenticator app and enter the six-digit code
        for Zoiko Mail. If you have lost access to the app, enter one of the
        recovery codes you saved when you set it up.
      </>
    ),
  },
  {
    question: "Can I sign in with Google or Microsoft?",
    answer: (
      <>
        Yes, where your organisation has enabled it. Choose{" "}
        <strong>Continue with Google</strong> or{" "}
        <strong>Continue with Microsoft</strong> and pick the account that uses
        the same email address as your Zoiko Mail account.
      </>
    ),
  },
  {
    question: "What does “Remember me for 30 days” do?",
    answer: (
      <>
        When ticked, this device stays signed in for up to 30 days while you
        keep using it. Unticked, you will be asked to sign in again after 7
        days. Leave it unticked on shared or public computers.
      </>
    ),
  },
  {
    question: "I belong to more than one workspace",
    answer: (
      <>
        After you sign in you will be asked which workspace to open. You can be
        signed in to one workspace at a time; opening another signs you out of
        the first.
      </>
    ),
  },
];

export default function HelpPage() {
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
            Help
          </h1>
          <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
            Answers to common sign-in questions.
          </p>

          <div className="mt-8 divide-y divide-slate-200 text-sm leading-7 text-slate-600 dark:divide-slate-800 dark:text-slate-300">
            {TOPICS.map(({ question, answer }) => (
              <details key={question} className="group py-4 first:pt-0">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 rounded text-base font-semibold text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500/50 dark:text-white [&::-webkit-details-marker]:hidden">
                  {question}
                  <span
                    aria-hidden
                    className="text-xl font-normal leading-none text-slate-400 transition-transform group-open:rotate-45"
                  >
                    +
                  </span>
                </summary>
                <p className="mt-2 [&_strong]:font-medium [&_strong]:text-slate-700 dark:[&_strong]:text-slate-200">
                  {answer}
                </p>
              </details>
            ))}
          </div>

          <section className="mt-8 rounded-xl bg-slate-50 p-5 dark:bg-slate-800/50">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Still need help?
            </h2>
            <p className="mt-1 text-sm leading-7 text-slate-600 dark:text-slate-300">
              Your workspace administrator can reset access for members of your
              organisation. For anything else, email{" "}
              <a
                href="mailto:support@zoikomail.com"
                className="font-medium text-teal-600 hover:underline dark:text-teal-400"
              >
                support@zoikomail.com
              </a>
              . Never include your password in an email; we will never ask for
              it.
            </p>
          </section>
        </article>
      </div>
    </main>
  );
}
