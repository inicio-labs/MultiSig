"use client";
import React, { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { SignatureScheme } from "@openzeppelin/miden-multisig-client";
import { MIDEN_NETWORK } from "@/config/psm";
import { useMultisig, useTokenEnv } from "@/contexts/MultisigContext";
import { WALLET_NAME, WALLET_RECONNECT_WAIT_MS, gateView, shouldOpenSavedAccount } from "@/lib/accountGate";
import { accountAddress } from "@/lib/findAccounts";
import { shortHex } from "@/lib/proposalDescription";
import { clearWalletCookie } from "@/lib/walletCookie";
import { midenWalletDisconnectedByUser } from "@/lib/walletReconnect";
import type { WalletSource } from "@/wallets/types";

const PRIMARY = "inline-flex h-10 min-w-[200px] items-center justify-center rounded-[8px] bg-[#FF5500] px-4 text-[14px] font-[500] text-white transition-colors hover:bg-[#E64A00] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5500] disabled:cursor-not-allowed disabled:opacity-60";
const SECONDARY = "inline-flex h-9 min-w-[200px] items-center justify-center rounded-[8px] border border-[rgba(0,0,0,0.12)] bg-white px-4 text-[13px] font-[500] text-[#111] transition-colors hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-60";
const EXTERNAL: WalletSource[] = ["miden-wallet", "para", "ledger"];

function savedValue(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function Spinner() {
  return <span aria-hidden className="h-5 w-5 animate-spin rounded-full border-2 border-[rgba(0,0,0,0.15)] border-t-[#FF5500]" />;
}

/**
 * Stands in for the dashboard page until an account is open (see
 * accountGate.ts): reconnecting, a button that names the wallet to connect,
 * or why the account could not open. A wallet connected while it shows opens
 * the saved account straight away.
 */
const AccountGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const {
    multisig,
    walletSource,
    setWalletSource,
    activeCommitment,
    loadingAccount,
    accountOperationBusy,
    startupGuardianConnecting,
    error,
    clientStartup,
    retryClientStartup,
    handleLoad,
    connectMidenWallet,
    midenWalletSession,
    openParaModal,
    paraSession,
    ledger,
    lastKnownAccount,
    sessionEnded,
  } = useMultisig();
  const router = useRouter();
  const { sdkReady } = useTokenEnv();
  const [savedId] = useState(() => savedValue("currentWalletId"));
  const [waitedForWallet, setWaitedForWallet] = useState(false);
  const [otherWallets, setOtherWallets] = useState(false);

  // The wallet reconnects on its own only once the client has started: the wait begins then.
  const started = clientStartup.phase === "ready";
  useEffect(() => {
    if (!started) return;
    const timer = setTimeout(() => setWaitedForWallet(true), WALLET_RECONNECT_WAIT_MS);
    return () => clearTimeout(timer);
  }, [started]);

  // A load is refused while another operation holds the account lock (connecting
  // the wallet holds it as its key arrives here), so opening waits for its end.
  // The start-up's own Guardian connection is the exception: a load waits for it.
  const blocked = loadingAccount || (accountOperationBusy && !startupGuardianConnecting);

  // A connected wallet opens the saved account, once per connection
  // (shouldOpenSavedAccount): a failed load waits for Try again, and an account
  // that closed (a session end) opens again with the same wallet only on a
  // click; another wallet that connects opens it at once. Ledger is connected
  // only by the user's click.
  const tried = useRef<string | null>(null);
  useEffect(() => {
    if (!activeCommitment) {
      tried.current = null;
      return;
    }
    const key = `${savedId}|${walletSource}|${activeCommitment}`;
    if (multisig) {
      tried.current = key;
      return;
    }
    if (!savedId || !shouldOpenSavedAccount({ accountOpen: false, loading: blocked, savedId, walletKey: key, triedKey: tried.current })) return;
    tried.current = key;
    handleLoad(savedId, schemeFor(walletSource)).catch(() => {
      // Shown below through `error`.
    });
  }, [multisig, blocked, savedId, activeCommitment, walletSource, handleLoad]);

  const view = gateView({
    accountOpen: Boolean(multisig),
    savedId,
    walletSource,
    walletConnected: Boolean(activeCommitment),
    loading: loadingAccount,
    startupError: clientStartup.phase === "error" ? clientStartup.error : null,
    error,
    // A wallet disconnected on purpose is not reconnected on its own: no wait.
    waitedForWallet: waitedForWallet || (walletSource === "miden-wallet" && midenWalletDisconnectedByUser()),
    sessionEnded,
  });
  if (view.kind === "open") return <>{children}</>;

  const connect = (source: WalletSource) => {
    setOtherWallets(false);
    // After a session end, the same wallet still connected: open the account
    // again, which starts a new session (one wallet approval). "Session ended"
    // stays until a load starts, so cancelling another wallet changes nothing.
    if (sessionEnded && source === walletSource && activeCommitment && savedId) {
      handleLoad(savedId, schemeFor(walletSource)).catch(() => {});
      return;
    }
    if (source === "ledger") {
      ledger.show();
    } else if (source === "para") {
      if (paraSession.connected) setWalletSource("para");
      else openParaModal();
    } else if (midenWalletSession.connected) {
      setWalletSource("miden-wallet");
    } else {
      void connectMidenWallet();
    }
  };

  let address = lastKnownAccount?.address;
  if (!address && savedId && sdkReady) {
    try {
      address = accountAddress(savedId, MIDEN_NETWORK);
    } catch {
      // No address line.
    }
  }

  // Which account: under the first line, above any button.
  const which = address && (
    <p className="font-mono text-[12px] text-[rgba(0,0,0,0.5)]" title={address}>{shortHex(address, 10, 6)}</p>
  );

  let body: React.ReactNode;
  switch (view.kind) {
    case "no-account":
      body = (
        <>
          <h1 className="text-[16px] font-[500] text-[#111]">No account open</h1>
          {/* The login page sends anyone with the account cookie back here: clear it first. */}
          <button type="button" onClick={() => { clearWalletCookie(); router.push("/login"); }} className={PRIMARY}>
            Open an account
          </button>
        </>
      );
      break;
    case "opening":
      body = (<><Spinner /><p className="text-[14px] text-[#111]">Opening your account…</p>{which}</>);
      break;
    case "connecting":
      body = (<><Spinner /><p className="text-[14px] text-[#111]">Connecting {WALLET_NAME[view.wallet]}…</p>{which}</>);
      break;
    case "connect":
    case "session-ended":
      body = (
        <>
          <h1 className="text-[16px] font-[500] text-[#111]">{view.kind === "session-ended" ? "Session ended" : "Connect your wallet"}</h1>
          {which}
          <button type="button" onClick={() => connect(view.wallet)} disabled={blocked || (view.wallet === "ledger" && ledger.open)} className={PRIMARY}>
            Connect {WALLET_NAME[view.wallet]}
          </button>
        </>
      );
      break;
    case "failed":
      body = (
        <>
          <h1 className="text-[16px] font-[500] text-[#111]">{view.retry === "startup" ? "Couldn't start" : "Couldn't open your account"}</h1>
          {which}
          <p role="alert" className="max-w-[420px] break-words text-[13px] text-red-700">{view.message}</p>
          <button
            type="button"
            onClick={() => {
              if (view.retry === "startup") void retryClientStartup();
              else if (savedId) handleLoad(savedId, schemeFor(walletSource)).catch(() => {});
            }}
            className={PRIMARY}
          >
            Try again
          </button>
        </>
      );
      break;
  }

  const canSwitch = view.kind === "connect" || view.kind === "session-ended" || (view.kind === "failed" && view.retry === "load");
  const others = EXTERNAL.filter((source) => source !== walletSource);

  return (
    <div className="flex min-h-[60vh] w-full items-center justify-center px-4 py-10">
      <div className="flex w-full max-w-[420px] flex-col items-center gap-3 text-center">
        {body}
        {canSwitch && !otherWallets && (
          <button type="button" onClick={() => setOtherWallets(true)} className="text-[12px] text-[rgba(0,0,0,0.55)] underline underline-offset-2 hover:text-[#111]">
            Use another wallet
          </button>
        )}
        {canSwitch && otherWallets && others.map((source) => (
          <button key={source} type="button" onClick={() => connect(source)} disabled={blocked} className={SECONDARY}>
            Connect {WALLET_NAME[source]}
          </button>
        ))}
      </div>
    </div>
  );
};

/** The scheme the account was last opened with; Ledger signs ECDSA. */
function schemeFor(source: WalletSource): SignatureScheme {
  if (source === "ledger") return "ecdsa";
  const saved = savedValue("currentWalletScheme");
  return saved === "ecdsa" || saved === "falcon" ? saved : "falcon";
}

export default AccountGate;
