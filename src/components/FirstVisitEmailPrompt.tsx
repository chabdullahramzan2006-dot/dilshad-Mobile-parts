"use client";

import { useState, useSyncExternalStore } from "react";
import type { FormEvent } from "react";
import { Modal } from "@/components/ui/Modal";

const EMAIL_STORAGE_KEY = "dilshad.firstVisitEmail";
const EMAIL_STORAGE_EVENT = "dilshad:first-visit-email-saved";

type EmailStorageStatus = "open" | "saved" | "unavailable";

function getEmailStorageStatus(): EmailStorageStatus {
  try {
    return window.localStorage.getItem(EMAIL_STORAGE_KEY) ? "saved" : "open";
  } catch {
    return "unavailable";
  }
}

function subscribeToEmailStorage(onStoreChange: () => void) {
  window.addEventListener("storage", onStoreChange);
  window.addEventListener(EMAIL_STORAGE_EVENT, onStoreChange);

  return () => {
    window.removeEventListener("storage", onStoreChange);
    window.removeEventListener(EMAIL_STORAGE_EVENT, onStoreChange);
  };
}

function getServerEmailStorageStatus(): EmailStorageStatus {
  return "saved";
}

export default function FirstVisitEmailPrompt() {
  const storageStatus = useSyncExternalStore(
    subscribeToEmailStorage,
    getEmailStorageStatus,
    getServerEmailStorageStatus,
  );
  const [dismissed, setDismissed] = useState(false);
  const [email, setEmail] = useState("");
  const [storageError, setStorageError] = useState("");
  const isOpen = !dismissed && storageStatus !== "saved";

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    try {
      window.localStorage.setItem(EMAIL_STORAGE_KEY, email.trim());
      window.dispatchEvent(new Event(EMAIL_STORAGE_EVENT));
    } catch (error) {
      console.error("Unable to save email in browser storage.", error);
      setStorageError("Could not save your email in this browser. Please try again.");
    }
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => setDismissed(true)}
      title="MongoDB is active"
      subtitle="Enter your email to continue."
      maxWidth="md"
    >
      <p className="mb-5 text-sm leading-6 text-slate-600 dark:text-slate-300">
        This is a static notice and does not check or change the database. Your email
        is saved only in this browser and is not sent anywhere.
      </p>
      {storageStatus === "unavailable" && (
        <p role="alert" className="mb-4 text-sm text-red-600 dark:text-red-400">
          This browser could not access local storage.
        </p>
      )}
      {storageError && (
        <p role="alert" className="mb-4 text-sm text-red-600 dark:text-red-400">
          {storageError}
        </p>
      )}
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label
            htmlFor="first-visit-email"
            className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-200"
          >
            Email address
          </label>
          <input
            id="first-visit-email"
            name="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-500/20 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
          />
        </div>
        <button
          type="submit"
          className="w-full rounded-lg bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-500 focus:ring-offset-2"
        >
          Save email
        </button>
      </form>
    </Modal>
  );
}
