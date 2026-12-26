import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  AppState,
  BackHandler,
  Image,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  useColorScheme,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { webLink } from "./api";
import { injectedBeforeLoad, parseWebMessage, stateScript, type AppSyncState } from "./bridge";
import { host, probe, type Connection } from "./connection";
import { requestNotifications, scheduler, type DailySchedule, type DailyStatus } from "./dailySync";
import type { Pairing } from "./pairing";
import { SYNC_RANGES } from "./settings";
import { radius, useTheme, type Theme } from "./theme";
import { useFolders } from "./useFolders";
import { useSync } from "./useSync";

// The typings default WebView's extra props to `undefined`, which TypeScript now intersects to `never`.
const PageView = WebView<object>;

/** The web app's `--panel`: its top bar and tab bar, which the system bars sit against. */
const BAR = { light: "#ffffff", dark: "#1b1b1b" };

/**
 * The paired phone's home: the Photomap web app once the computer answers, a "can't reach it"
 * screen when it doesn't. Syncs by itself on opening and on coming back to the app.
 */
export function Home({
  pairing,
  onUnpair,
  onRescan,
}: {
  pairing: Pairing;
  onUnpair: () => void;
  onRescan: () => void;
}) {
  const [connection, setConnection] = useState<Connection>({ state: "checking" });
  /** The one-time sign-in link the WebView opens with; null until the computer answers. */
  const [webUrl, setWebUrl] = useState<string | null>(null);
  const latest = useRef(0);
  const [schedule, setSchedule] = useState<DailySchedule>();
  const [scheduleError, setScheduleError] = useState<string>();
  const [scheduleSaving, setScheduleSaving] = useState(false);
  const savingSchedule = useRef(false);
  const [dailyStatus, setDailyStatus] = useState<DailyStatus | null>(null);

  // Scheduled syncs run while the app is away, so look again each time it comes back.
  useEffect(() => {
    const load = () => void scheduler?.getDailyStatus().then(setDailyStatus).catch(() => {});
    load();
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") load();
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    void scheduler?.getDailySchedule().then(setSchedule).catch(() => {
      setScheduleError("PhotoMap couldn't load the daily schedule.");
    });
  }, []);

  async function saveSchedule({ enabled, minute, skipLowBattery }: DailySchedule) {
    if (
      !scheduler ||
      savingSchedule.current ||
      typeof enabled !== "boolean" ||
      !Number.isInteger(minute) ||
      minute < 0 ||
      minute >= 1440 ||
      typeof skipLowBattery !== "boolean"
    ) return;
    savingSchedule.current = true;
    setScheduleSaving(true);
    setScheduleError(undefined);
    try {
      await scheduler.setDailySchedule(enabled, minute, skipLowBattery);
      setSchedule({ enabled, minute, skipLowBattery });
      if (enabled) void requestNotifications();
      else setDailyStatus(null);
    } catch {
      setScheduleError("PhotoMap couldn't save the daily schedule. Try again.");
    } finally {
      savingSchedule.current = false;
      setScheduleSaving(false);
    }
  }

  const connectionRef = useRef(connection);
  const startSync = useRef<((auto: boolean) => void) | null>(null);

  /**
   * Checks the computer is there. A `quiet` check (the web app is already showing) keeps it on
   * screen while it asks, and only swaps it out if the computer has gone.
   */
  const connect = useCallback(
    (quiet: boolean) => {
      const id = ++latest.current;
      return probe(pairing).then(async (next) => {
        if (id !== latest.current) return;
        if (next.state !== "online") {
          setConnection(next);
          setWebUrl(null);
          return;
        }
        if (!quiet || connectionRef.current.state !== "online") {
          try {
            const url = await webLink(pairing);
            if (id !== latest.current) return;
            setWebUrl(url);
          } catch (e) {
            if (id === latest.current) {
              setConnection({ state: "offline", reason: e instanceof Error ? e.message : String(e) });
            }
            return;
          }
        }
        setConnection(next);
        startSync.current?.(true);
      });
    },
    [pairing],
  );

  const folders = useFolders();
  const sync = useSync(pairing, () => void connect(true), folders.refresh);
  const runningRef = useRef(sync.state.running);
  useLayoutEffect(() => {
    connectionRef.current = connection;
    runningRef.current = sync.state.running;
    startSync.current = sync.start;
  }, [connection, sync.state.running, sync.start]);

  const retry = useCallback(() => {
    setConnection({ state: "checking" });
    void connect(false);
  }, [connect]);

  useEffect(() => {
    void connect(false);
    const sub = AppState.addEventListener("change", (s) => {
      if (s !== "active" || runningRef.current) return;
      if (connectionRef.current.state === "online") void connect(true);
      else retry();
    });
    return () => sub.remove();
  }, [connect, retry]);

  if (connection.state === "online" && webUrl) {
    return (
      <WebShell
        pairing={pairing}
        url={webUrl}
        state={{
          server: connection.name,
          host: host(pairing.url),
          ranges: SYNC_RANGES.map(({ id, label }) => ({ id, label })),
          ...sync.state,
          folders: folders.state,
          schedule,
          scheduleSaving,
          scheduleError,
          dailyStatus,
        }}
        onSync={() => sync.start(false)}
        onStop={sync.stop}
        onRange={sync.setRange}
        onFolders={(ids, on) => {
          if (!sync.state.running) folders.setOn(ids, on);
        }}
        onSchedule={saveSchedule}
        onRescan={onRescan}
        onUnpair={() => confirmUnpair(pairing, onUnpair)}
        onLost={retry}
        onExpired={async () => {
          try {
            setWebUrl(await webLink(pairing));
          } catch {
            retry();
          }
        }}
      />
    );
  }

  return <Status connection={connection} pairing={pairing} onRetry={retry} onRescan={onRescan} />;
}

function confirmUnpair(pairing: Pairing, onUnpair: () => void) {
  Alert.alert("Unpair this phone?", `It will stop syncing to ${pairing.name} until you scan the code again.`, [
    { text: "Cancel", style: "cancel" },
    { text: "Unpair", style: "destructive", onPress: onUnpair },
  ]);
}

function WebShell({
  pairing,
  url,
  state,
  onSync,
  onStop,
  onRange,
  onFolders,
  onSchedule,
  onRescan,
  onUnpair,
  onLost,
  onExpired,
}: {
  pairing: Pairing;
  url: string;
  state: AppSyncState;
  onSync(): void;
  onStop(): void;
  onRange(id: string): void;
  onFolders(ids: string[], on: boolean): void;
  onSchedule(schedule: DailySchedule): void;
  onRescan(): void;
  onUnpair(): void;
  /** The page couldn't load at all: the computer has probably gone to sleep. */
  onLost(): void;
  /** The computer refused the page: the sign-in link expired before it was used. */
  onExpired(): void;
}) {
  const web = useRef<WebView<object>>(null);
  const system = useColorScheme();
  const [dark, setDark] = useState(system === "dark");
  const [loaded, setLoaded] = useState(false);
  const canGoBack = useRef(false);
  const retried = useRef(false);
  const script = stateScript(state);

  // Every change goes to the page whole; it's small, and the page then never has to catch up.
  useEffect(() => {
    web.current?.injectJavaScript(script);
  }, [script]);

  // Android's back button walks back through the web app (closing a photo, the library…) before leaving.
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (!canGoBack.current) return false;
      web.current?.goBack();
      return true;
    });
    return () => sub.remove();
  }, []);

  function onMessage(e: WebViewMessageEvent) {
    const msg = parseWebMessage(e.nativeEvent.data);
    switch (msg?.type) {
      case "ready":
        web.current?.injectJavaScript(script);
        break;
      case "sync":
        onSync();
        break;
      case "stop":
        onStop();
        break;
      case "range":
        onRange(msg.id);
        break;
      case "folders":
        onFolders(msg.ids, msg.on);
        break;
      case "schedule":
        onSchedule(msg);
        break;
      case "settings":
        void Linking.openSettings();
        break;
      case "rescan":
        onRescan();
        break;
      case "unpair":
        onUnpair();
        break;
      case "theme":
        setDark(msg.dark);
        break;
    }
  }

  const bar = dark ? BAR.dark : BAR.light;
  const theme = useTheme();

  return (
    // Edge to edge: the page pads itself for the system bars with env(safe-area-inset-*), which the
    // WebView reports, so padding here as well would leave a gap above and below it.
    <View style={[styles.fill, { backgroundColor: bar }]}>
      <StatusBar style={dark ? "light" : "dark"} />
      <PageView
        ref={web}
        source={{ uri: url }}
        style={[styles.fill, { backgroundColor: bar }]}
        injectedJavaScriptBeforeContentLoaded={injectedBeforeLoad}
        onMessage={onMessage}
        onNavigationStateChange={(nav) => {
          canGoBack.current = nav.canGoBack;
        }}
        onShouldStartLoadWithRequest={(req) => {
          // Links out of Photomap (a map's attribution, say) open in the browser instead.
          if (req.isTopFrame === false || req.url.startsWith(pairing.url) || !/^https?:/.test(req.url)) return true;
          void Linking.openURL(req.url);
          return false;
        }}
        onLoadEnd={() => setLoaded(true)}
        onError={onLost}
        onHttpError={(e) => {
          if (e.nativeEvent.statusCode !== 401 || retried.current) return;
          retried.current = true;
          onExpired();
        }}
        onRenderProcessGone={() => web.current?.reload()}
        domStorageEnabled
        javaScriptEnabled
        allowsInlineMediaPlayback
        allowsFullscreenVideo
        mediaPlaybackRequiresUserAction={false}
        setSupportMultipleWindows={false}
        overScrollMode="never"
        // The page sets its own sizes; the system font scale would only break its layout.
        textZoom={100}
        webviewDebuggingEnabled={__DEV__}
      />
      {!loaded ? (
        <View style={[StyleSheet.absoluteFill, styles.center, { backgroundColor: theme.background }]}>
          <ActivityIndicator color={theme.muted} />
        </View>
      ) : null}
    </View>
  );
}

/** Shown while connecting, and when the computer can't be reached or no longer accepts this phone. */
function Status({
  connection,
  pairing,
  onRetry,
  onRescan,
}: {
  connection: Connection;
  pairing: Pairing;
  onRetry(): void;
  onRescan(): void;
}) {
  const theme = useTheme();
  const s = makeStyles(theme);

  if (connection.state === "checking" || connection.state === "online") {
    return (
      <SafeAreaView style={[s.screen, styles.center]}>
        <StatusBar style="auto" />
        <Image source={require("../assets/splash-icon.png")} style={s.logo} accessibilityIgnoresInvertColors />
        <ActivityIndicator color={theme.muted} />
        <Text style={s.help}>Connecting to {pairing.name}…</Text>
      </SafeAreaView>
    );
  }

  const unpaired = connection.state === "unpaired";
  return (
    <SafeAreaView style={s.screen}>
      <StatusBar style="auto" />
      <View style={s.copy}>
        <Image source={require("../assets/splash-icon.png")} style={s.logoStart} accessibilityIgnoresInvertColors />
        <Text style={s.title}>
          {unpaired ? `${pairing.name} no longer accepts this phone` : `Can't reach ${pairing.name}`}
        </Text>
        <Text style={s.body}>
          {unpaired
            ? "The phones were unpaired in Photomap. Scan the new code in Library → Phone sync."
            : "It's probably asleep. Wake it and try again."}
        </Text>
        {!unpaired ? (
          <Text style={s.help}>
            {connection.reason} If it&apos;s awake, check the phone is on the same wifi and that Accept phones on this
            network is ticked in Photomap&apos;s Library → Phone sync.
          </Text>
        ) : null}
      </View>
      {unpaired ? (
        <Pressable style={s.button} onPress={onRescan}>
          <Text style={s.buttonText}>Scan new code</Text>
        </Pressable>
      ) : (
        <>
          <Pressable style={s.button} onPress={onRetry}>
            <Text style={s.buttonText}>Try again</Text>
          </Pressable>
          <Pressable style={s.secondary} onPress={onRescan} hitSlop={8}>
            <Text style={s.link}>Scan new code</Text>
          </Pressable>
        </>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { alignItems: "center", justifyContent: "center", gap: 14 },
});

function makeStyles(t: Theme) {
  return StyleSheet.create({
    screen: { flex: 1, padding: 24, backgroundColor: t.background },
    copy: { flex: 1, justifyContent: "center", gap: 14 },
    logo: { width: 96, height: 96 },
    // The pin fills the middle 45% of the image: pull it back so it lines up with the text.
    logoStart: { width: 96, height: 96, marginLeft: -26, marginBottom: -8 },
    title: { fontSize: 26, fontWeight: "600", color: t.text },
    body: { fontSize: 16, lineHeight: 23, color: t.text },
    help: { fontSize: 14, lineHeight: 20, color: t.muted },
    button: { backgroundColor: t.accent, borderRadius: radius.control, paddingVertical: 15, alignItems: "center" },
    buttonText: { fontSize: 17, fontWeight: "600", color: t.accentText },
    secondary: { alignItems: "center", paddingTop: 14 },
    link: { fontSize: 15, color: t.accentInk, fontWeight: "600" },
  });
}
