import { invoke } from "@tauri-apps/api/core";
import {
    type FormEvent,
    type ReactNode,
    useEffect,
    useRef,
    useState,
} from "react";
import { asProblem, InlineFailure, type Problem } from "./Problem";
import { SetupPage } from "./SetupPage";

type Status = { status: "preparing" | "missing" | "valid" | "expired" };
const STATUS = "native_operator_license_status";

export function NativeOperatorLicense({
    preparation,
    failure,
    onRetry,
    onContinue,
    children,
}: {
    preparation: "preparing" | "complete" | "failed" | undefined;
    failure: Problem | null;
    onRetry: () => void;
    onContinue: () => void;
    children: ReactNode;
}) {
    const [license, setLicense] = useState<Status | null>();
    const [problem, setProblem] = useState<Problem | null>(null);
    const [submitting, setSubmitting] = useState(false);
    const field = useRef<HTMLInputElement>(null);

    useEffect(() => {
        let ignore = false;
        invoke<Status | null>(STATUS).then(
            (answer) => {
                if (ignore) return;
                setLicense(answer ?? null);
                if (
                    answer?.status === "preparing" &&
                    preparation === "complete"
                ) {
                    setProblem({
                        said: "OpenBot could not verify the prepared native installation.",
                    });
                }
            },
            (error: unknown) => {
                if (ignore) return;
                if (
                    String(error).toLowerCase() ===
                    `command ${STATUS} not found`
                ) {
                    setLicense(null);
                } else {
                    setProblem(asProblem(error));
                }
            },
        );
        return () => {
            ignore = true;
        };
    }, [preparation]);

    if (license === null) return children;

    async function importLicense(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const input = field.current;
        if (!input?.value || submitting) return;
        const token = input.value;
        input.value = "";
        setProblem(null);
        setSubmitting(true);
        try {
            setLicense(
                await invoke<Status>("native_operator_license_import", {
                    token,
                }),
            );
        } catch (error) {
            setProblem(asProblem(error));
        } finally {
            setSubmitting(false);
        }
    }

    const readyToImport = Boolean(license && license.status !== "preparing");
    return (
        <SetupPage
            heading="Deployment license"
            lede="Enter the license your operator issued for this installation."
            footer={
                license?.status === "valid" && (
                    <div className="row">
                        <button
                            type="button"
                            onClick={onContinue}
                            disabled={submitting}
                        >
                            Continue
                        </button>
                    </div>
                )
            }
        >
            {readyToImport ? (
                <form onSubmit={importLicense}>
                    <div className="field">
                        <label htmlFor="native-operator-license">
                            Operator-issued license
                        </label>
                        <input
                            id="native-operator-license"
                            ref={field}
                            type="password"
                            autoComplete="off"
                            spellCheck={false}
                            required
                            maxLength={16_384}
                            disabled={submitting}
                        />
                    </div>
                    <div className="row">
                        <button type="submit" disabled={submitting}>
                            {submitting ? "Verifying…" : "Import license"}
                        </button>
                    </div>
                </form>
            ) : !problem && preparation !== "failed" ? (
                <p role="status">Preparing the local installation…</p>
            ) : null}
            {license?.status === "valid" && (
                <p role="status">Deployment license verified.</p>
            )}
            {license?.status === "expired" && (
                <p role="status">The saved deployment license has expired.</p>
            )}
            {problem && <InlineFailure problem={problem} />}
            {preparation === "failed" && failure && (
                <InlineFailure problem={failure} />
            )}
            {preparation === "failed" && (
                <div className="row">
                    <button type="button" onClick={onRetry}>
                        Retry preparation
                    </button>
                </div>
            )}
        </SetupPage>
    );
}
