import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const MOVING_THRESHOLD_KMH = 2;
const REPEAT_ALERT_MS = 4500;

type MotionState = "moving" | "halt";

export default function App() {
  const [isTracking, setIsTracking] = useState(false);
  const [speedLimit, setSpeedLimit] = useState(60);
  const [currentSpeed, setCurrentSpeed] = useState(0);
  const [motionState, setMotionState] = useState<MotionState>("halt");
  const [statusMessage, setStatusMessage] = useState("Ready to start");
  const [femaleVoice, setFemaleVoice] = useState<SpeechSynthesisVoice | null>(
    null
  );
  const [voiceReady, setVoiceReady] = useState(false);
  const [_pipActive, setPipActive] = useState(false);

  const watchIdRef = useRef<number | null>(null);
  const repeatAlertRef = useRef<number | null>(null);
  const latestSpeedRef = useRef(0);
  const speedLimitRef = useRef(speedLimit);
  const wasAboveLimitRef = useRef(false);
  const motionStateRef = useRef<MotionState>("halt");
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);
  const pipWindowRef = useRef<Window | null>(null);

  // ─── Speech queue system ───────────────────────────────────────────
  // Instead of cancelling + speaking immediately, we maintain a queue.
  // A new utterance is only started once the previous one fires "onend".
  const speechQueueRef = useRef<string[]>([]);
  const isSpeakingRef = useRef(false);
  const femaleVoiceRef = useRef<SpeechSynthesisVoice | null>(null);

  // Keep the ref in sync with state
  useEffect(() => {
    femaleVoiceRef.current = femaleVoice;
  }, [femaleVoice]);

  // Keep speedLimitRef in sync
  useEffect(() => {
    speedLimitRef.current = speedLimit;
  }, [speedLimit]);

  const processQueue = useCallback(() => {
    if (!("speechSynthesis" in window)) return;
    if (isSpeakingRef.current) return; // something is already playing
    if (speechQueueRef.current.length === 0) return; // nothing to say

    const message = speechQueueRef.current.shift()!;
    const utterance = new SpeechSynthesisUtterance(message);

    if (femaleVoiceRef.current) {
      utterance.voice = femaleVoiceRef.current;
    }
    utterance.pitch = 1.08;

    isSpeakingRef.current = true;

    utterance.onend = () => {
      isSpeakingRef.current = false;
      processQueue(); // pick up the next item in the queue
    };

    utterance.onerror = () => {
      isSpeakingRef.current = false;
      processQueue();
    };

    window.speechSynthesis.speak(utterance);
  }, []);

  /** Enqueue a message – it will play after any currently-playing sentence ends */
  const speak = useCallback(
    (message: string) => {
      if (!("speechSynthesis" in window)) return;
      speechQueueRef.current.push(message);
      processQueue();
    },
    [processQueue]
  );

  /** Clear the entire queue and stop whatever is playing right now */
  const clearSpeechQueue = useCallback(() => {
    speechQueueRef.current = [];
    isSpeakingRef.current = false;
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
  }, []);

  // ─── PiP ───────────────────────────────────────────────────────────
  const pipSupported = useMemo(() => {
    return "documentPictureInPicture" in window;
  }, []);

  const updatePipView = useCallback(() => {
    if (!pipWindowRef.current || pipWindowRef.current.closed) return;

    const doc = pipWindowRef.current.document;
    const speedEl = doc.getElementById("pip-speed");
    const limitEl = doc.getElementById("pip-limit");
    const stateEl = doc.getElementById("pip-state");
    const trackingEl = doc.getElementById("pip-tracking");

    if (speedEl)
      speedEl.textContent = `${Math.round(currentSpeed)} km/h`;
    if (limitEl)
      limitEl.textContent = `Limit ${Math.round(speedLimit)} km/h`;
    if (stateEl)
      stateEl.textContent =
        motionState === "moving" ? "Vehicle moving" : "Vehicle is in halt";
    if (trackingEl) {
      trackingEl.textContent = isTracking ? "Monitoring ON" : "Monitoring OFF";
      trackingEl.className = isTracking ? "on" : "off";
    }
  }, [currentSpeed, isTracking, motionState, speedLimit]);

  // ─── Voice init ────────────────────────────────────────────────────
  const getFemaleVoice = useCallback(() => {
    if (!("speechSynthesis" in window)) return null;

    const voices = window.speechSynthesis.getVoices();
    if (!voices.length) return null;

    const femaleKeywords = [
      "female",
      "woman",
      "siri",
      "google uk english female",
      "aria",
      "zira",
      "jenny",
      "susan",
    ];

    return (
      voices.find((v) =>
        femaleKeywords.some((k) => v.name.toLowerCase().includes(k))
      ) ||
      voices.find((v) => v.lang.toLowerCase().startsWith("en")) ||
      voices[0]
    );
  }, []);

  // ─── Alert helpers ─────────────────────────────────────────────────
  const stopRepeatingAlert = useCallback(() => {
    if (repeatAlertRef.current) clearInterval(repeatAlertRef.current);
    repeatAlertRef.current = null;
  }, []);

  const startRepeatingAlert = useCallback(() => {
    stopRepeatingAlert();
    repeatAlertRef.current = window.setInterval(() => {
      if (latestSpeedRef.current > speedLimitRef.current) {
        speak(
          `Sir, you are above ${Math.round(latestSpeedRef.current)} speed`
        );
      }
    }, REPEAT_ALERT_MS);
  }, [speak, stopRepeatingAlert]);

  // ─── Wake lock ─────────────────────────────────────────────────────
  const requestWakeLock = useCallback(async () => {
    try {
      wakeLockRef.current = await navigator.wakeLock.request("screen");
    } catch {
      setStatusMessage("Keep screen on for best results.");
    }
  }, []);

  const releaseWakeLock = useCallback(async () => {
    if (wakeLockRef.current) await wakeLockRef.current.release();
    wakeLockRef.current = null;
  }, []);

  // ─── Tracking ──────────────────────────────────────────────────────
  const stopTracking = useCallback(async () => {
    if (watchIdRef.current)
      navigator.geolocation.clearWatch(watchIdRef.current);

    stopRepeatingAlert();
    clearSpeechQueue();
    setIsTracking(false);
    setCurrentSpeed(0);
    setMotionState("halt");
    setStatusMessage("Monitoring stopped");
    await releaseWakeLock();
  }, [releaseWakeLock, stopRepeatingAlert, clearSpeechQueue]);

  const onPositionUpdate = useCallback(
    (position: GeolocationPosition) => {
      const speedKmh = Math.max(
        0,
        (position.coords.speed ?? 0) * 3.6
      );
      latestSpeedRef.current = speedKmh;
      setCurrentSpeed(speedKmh);

      const moving = speedKmh > MOVING_THRESHOLD_KMH;
      const nextState: MotionState = moving ? "moving" : "halt";

      if (motionStateRef.current !== nextState) {
        motionStateRef.current = nextState;
        setMotionState(nextState);
        speak(
          nextState === "moving"
            ? "Vehicle moving"
            : "Vehicle is in halt"
        );
      }

      if (speedKmh > speedLimitRef.current) {
        if (!wasAboveLimitRef.current) {
          wasAboveLimitRef.current = true;
          speak(
            `Sir, you are above ${Math.round(speedKmh)} speed`
          );
          startRepeatingAlert();
        }
      } else {
        wasAboveLimitRef.current = false;
        stopRepeatingAlert();
      }
    },
    [speak, startRepeatingAlert, stopRepeatingAlert]
  );

  const startTracking = useCallback(async () => {
    if (!voiceReady) return;

    watchIdRef.current = navigator.geolocation.watchPosition(
      onPositionUpdate,
      (err) => setStatusMessage(`GPS error: ${err.message}`),
      { enableHighAccuracy: true, maximumAge: 0 }
    );

    setIsTracking(true);
    setStatusMessage("Monitoring started");
    speak("Sajin Rides monitoring started");
    await requestWakeLock();
  }, [onPositionUpdate, requestWakeLock, speak, voiceReady]);

  // ─── PiP open ──────────────────────────────────────────────────────
  const openPip = useCallback(async () => {
    if (!pipSupported) return;

    const pipWindow = await (
      window as any
    ).documentPictureInPicture.requestWindow({
      width: 330,
      height: 220,
    });

    pipWindowRef.current = pipWindow;

    pipWindow.document.head.innerHTML = `
      <style>
        body { margin:0; background:#000; color:#e2e8f0; display:grid; place-items:center; height:100vh; font-family:system-ui,sans-serif; }
        .speed { font-size:44px; color:#38bdf8; text-shadow:0 0 10px rgba(56,189,248,0.6); }
        .on { color:#4ade80; }
        .off { color:#f87171; }
      </style>
    `;

    pipWindow.document.body.innerHTML = `
      <div style="text-align:center">
        <div id="pip-speed" class="speed">0 km/h</div>
        <div id="pip-limit">Limit ${speedLimit}</div>
        <div id="pip-state">Vehicle is in halt</div>
        <div id="pip-tracking" class="off">Monitoring OFF</div>
      </div>
    `;

    setPipActive(true);
    updatePipView();
  }, [pipSupported, speedLimit, updatePipView]);

  // ─── Effects ───────────────────────────────────────────────────────
  useEffect(() => {
    const loadVoices = () => {
      const v = getFemaleVoice();
      if (v) {
        setFemaleVoice(v);
        setVoiceReady(true);
      }
    };
    loadVoices();
    if ("speechSynthesis" in window) {
      window.speechSynthesis.onvoiceschanged = loadVoices;
    }
  }, [getFemaleVoice]);

  useEffect(() => {
    updatePipView();
  }, [updatePipView]);

  // ─── Derived UI state ──────────────────────────────────────────────
  const isOverLimit = currentSpeed > speedLimit;
  const speedColor = isOverLimit
    ? "text-red-500 drop-shadow-[0_0_18px_rgba(239,68,68,0.8)]"
    : "text-sky-400 drop-shadow-[0_0_10px_rgba(56,189,248,0.7)]";

  return (
    <main className="min-h-screen bg-gradient-to-b from-gray-950 via-black to-gray-950 text-white flex items-center justify-center px-4">
      <div className="w-full max-w-md text-center">
        {/* Header */}
        <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight mb-1 bg-gradient-to-r from-sky-400 to-cyan-300 bg-clip-text text-transparent">
          Sajin Rides
        </h1>
        <p className="text-xs text-slate-500 mb-8 uppercase tracking-widest">
          Speed Monitor
        </p>

        {/* Speed display */}
        <div className="relative mx-auto w-56 h-56 rounded-full border-2 border-slate-800 flex flex-col items-center justify-center mb-8 bg-black/50 backdrop-blur">
          {/* outer glow ring when over limit */}
          {isOverLimit && (
            <div className="absolute inset-0 rounded-full border-2 border-red-500 animate-ping opacity-30" />
          )}
          <span className={`text-7xl font-black tabular-nums ${speedColor} transition-colors duration-300`}>
            {Math.round(currentSpeed)}
          </span>
          <span className="text-sm text-slate-400 -mt-1">km/h</span>

          {/* motion badge */}
          <span
            className={`mt-3 text-[10px] font-semibold uppercase tracking-widest px-3 py-0.5 rounded-full ${
              motionState === "moving"
                ? "bg-green-500/20 text-green-400"
                : "bg-slate-700/40 text-slate-500"
            }`}
          >
            {motionState === "moving" ? "Moving" : "Halt"}
          </span>
        </div>

        {/* Speed limit input */}
        <label className="block text-left text-xs text-slate-500 uppercase tracking-wider mb-1">
          Speed Limit (km/h)
        </label>
        <input
          type="number"
          value={speedLimit}
          onChange={(e) => {
            const v = Number(e.target.value);
            setSpeedLimit(v);
          }}
          className="w-full bg-black/60 border border-slate-800 rounded-lg p-3 mb-6 text-white text-lg focus:border-sky-500 focus:outline-none transition-colors"
        />

        {/* Action buttons */}
        <div className="flex gap-3 justify-center">
          <button
            disabled={isTracking}
            onClick={startTracking}
            className={`flex-1 rounded-lg border px-4 py-3 text-sm font-semibold transition-all ${
              isTracking
                ? "border-slate-700 text-slate-600 cursor-not-allowed"
                : "border-sky-500 text-sky-300 hover:bg-sky-500/20 active:scale-95"
            }`}
          >
            ▶ Start
          </button>

          <button
            disabled={!isTracking}
            onClick={stopTracking}
            className={`flex-1 rounded-lg border px-4 py-3 text-sm font-semibold transition-all ${
              !isTracking
                ? "border-slate-700 text-slate-600 cursor-not-allowed"
                : "border-rose-500 text-rose-300 hover:bg-rose-500/20 active:scale-95"
            }`}
          >
            ■ Stop
          </button>

          {pipSupported && (
            <button
              onClick={openPip}
              className="rounded-lg border border-slate-700 px-4 py-3 text-sm font-semibold text-slate-300 hover:border-sky-500 hover:text-sky-300 transition-all active:scale-95"
              title="Picture in Picture"
            >
              ⧉ PiP
            </button>
          )}
        </div>

        {/* Status */}
        <p
          className={`mt-6 text-sm ${
            isTracking ? "text-green-400" : "text-slate-500"
          }`}
        >
          {statusMessage}
        </p>

        {/* Voice status */}
        <p className="mt-1 text-[10px] text-slate-700">
          Voice: {femaleVoice ? femaleVoice.name : "loading…"}
        </p>
      </div>
    </main>
  );
}
