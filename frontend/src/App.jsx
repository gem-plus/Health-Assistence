import { useCallback, useEffect, useRef, useState } from "react";
import Chat from "./pages/Chat";
import Landing from "./pages/Landing";
import { getReady } from "./api/client";

const READY_RETRY_MS = 5000;
const READY_MAX_WAIT_MS = 120000;

function App() {
  const [view, setView] = useState("landing");
  const [serviceStatus, setServiceStatus] = useState("waking");
  const retryTimeoutRef = useRef(null);
  const startedAtRef = useRef(0);
  const cancelledRef = useRef(false);

  const clearRetryTimeout = useCallback(() => {
    if (retryTimeoutRef.current !== null) {
      clearTimeout(retryTimeoutRef.current);
      retryTimeoutRef.current = null;
    }
  }, []);

  const checkReady = useCallback(async () => {
    try {
      await getReady();
      if (cancelledRef.current) return;
      clearRetryTimeout();
      setServiceStatus("ready");
    } catch {
      if (cancelledRef.current) return;
      const elapsed = Date.now() - startedAtRef.current;
      if (elapsed >= READY_MAX_WAIT_MS) {
        clearRetryTimeout();
        setServiceStatus("failed");
        return;
      }
      setServiceStatus("waking");
      clearRetryTimeout();
      retryTimeoutRef.current = setTimeout(() => {
        void checkReady();
      }, READY_RETRY_MS);
    }
  }, [clearRetryTimeout]);

  const startReadinessCheck = useCallback(() => {
    cancelledRef.current = false;
    startedAtRef.current = Date.now();
    setServiceStatus("waking");
    clearRetryTimeout();
    void checkReady();
  }, [checkReady, clearRetryTimeout]);

  useEffect(() => {
    startReadinessCheck();
    return () => {
      cancelledRef.current = true;
      clearRetryTimeout();
    };
  }, [startReadinessCheck, clearRetryTimeout]);

  const handleRetry = () => {
    startReadinessCheck();
  };

  const isReady = serviceStatus === "ready";

  return (
    <>
      {view === "landing" ? (
        <Landing onStart={() => setView("chat")} />
      ) : (
        <Chat
          view={view}
          onViewChange={setView}
          isReady={isReady}
          serviceStatus={serviceStatus}
          onRetryReady={handleRetry}
        />
      )}
    </>
  );
}

export default App;
