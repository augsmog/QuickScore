import { SafeScreen } from "../../src/ui/SafeScreen";
import { requestOCRConsent } from "../../src/services/ocr-consent";
import { applyCourseHoles, scorecardScanContext } from "../../src/services/ocr-review";
import { useAuthStore } from "../../src/stores/auth-store";
import { useContestStore } from "../../src/stores/contest-store";
import { useState, useRef, useCallback, useEffect } from "react";
import { View, Text, Pressable, Image, Dimensions, Platform, TextInput, ScrollView } from "react-native";
import { useRouter, useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { CameraView as CameraHandle, FlashMode } from "expo-camera";
import { CameraView, useCameraPermissions } from "../../src/services/scorecard-camera";
import {
  X,
  Camera,
  Lock,
  RotateCcw,
  Check,
  SwitchCamera,
  ImageIcon,
  Zap,
  ZapOff,
} from "lucide-react-native";
import * as Haptics from "expo-haptics";
import { COLORS, FONTS, TYPOGRAPHY, RADII, GLOW } from "../../src/ui/theme";
import { useScanStore } from "../../src/stores/scan-store";
import { proEnabled } from "../../src/services/entitlements";
import { scanScorecard } from "../../src/services/ocr-service";
import { webAnalytics } from "../../src/services/analytics";

import { OFFLINE_MODE } from "../../src/config/offline";
import { NATIVE_OCR_DISABLED, NATIVE_OCR_DISABLED_MESSAGE } from "../../src/config/native-ocr";
import { parseScoreGrid, textToGrid } from "../../src/services/score-parser";
import { posthog } from "../../src/config/posthog";
import { posthogAppLogger } from "../../src/services/posthog-log";

const { width: SCREEN_WIDTH } = Dimensions.get("window");
const FRAME_WIDTH = SCREEN_WIDTH - 80;
const FRAME_HEIGHT = FRAME_WIDTH * 0.75; // 4:3 aspect
const CORNER_SIZE = 32;
const CORNER_THICKNESS = 3;

type ScanPhase =
  | "text-entry"
  | "ready"
  | "capturing"
  | "preview"
  | "processing"
  | "done"
  | "paywall"
  | "error";

type FlashOption = "off" | "on" | "auto";

export default function ScanScreen() {
  const router = useRouter();
  const { contestId, groupId, mode } = useLocalSearchParams<{ contestId?: string; groupId?: string; mode?: string }>();
  const isPartial = mode === "partial";
  const reviewPathname = isPartial ? "/scan/partial-review" : "/scan/review";
  const selectedContest = useContestStore(s => s.contests.find(c => c.id === contestId));
  const selectedRound = selectedContest?.rounds?.find(r => r.number === selectedContest.currentRound);
  const requiredHoles = (selectedRound?.course ?? selectedContest?.course)?.holes.map(h => h.num);
  const scanContext = () => {
    const auth = useAuthStore.getState();
    const account = auth.isAnonymous ? "anonymous" : auth.session?.user.id ?? "signed-out";
    const contest = useContestStore.getState().contests.find(c => c.id === contestId);
    const round = contest?.isTournament ? contest.rounds?.find(r => r.number === contest.currentRound) : undefined;
    return scorecardScanContext(account, contestId, round?.id ?? null, contest);
  };
  // Any intervening account/round transition invalidates in-flight work, even A -> B -> A.
  const intakeGeneration = useRef(0);
  useEffect(() => {
    if (!contestId) return;
    let context = scanContext();
    const observe = () => {
      const next = scanContext();
      if (next !== context) {
        intakeGeneration.current += 1;
        context = next;
        setErrorMessage("The account, round, or group changed. Return to the active round and review again.");
        setPhase("error");
      }
    };
    const stopAuth = useAuthStore.subscribe(observe);
    const stopContest = useContestStore.subscribe(observe);
    return () => { intakeGeneration.current += 1; stopAuth(); stopContest(); };
  }, [contestId, groupId, isPartial]);
  const [permission, requestPermission] = useCameraPermissions();
  const [phase, setPhase] = useState<ScanPhase>("ready");
  const [scorecardText, setScorecardText] = useState("");
  const [textError, setTextError] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [photoUri, setPhotoUri] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [flashMode, setFlashMode] = useState<FlashOption>("off");
  const [facing, setFacing] = useState<"back" | "front">("back");
  const cameraRef = useRef<CameraHandle>(null);
  const insets = useSafeAreaInsets();
  const { canScan, getRemainingFreeScans, isPro } =
    useScanStore();

  const handleCapture = useCallback(async () => {
    if (!cameraRef.current) return;

    if (!canScan()) {
      // AUG-826: never route to the Pro paywall while pro_enabled is off. Scans are
      // unlimited then (scanAllowance resolves to td), so canScan() is always true and
      // this branch is unreachable; the guard keeps it provably unreachable for Pro.
      if (proEnabled()) setPhase("paywall");
      return;
    }

    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setPhase("capturing");

    try {
      const photo = await cameraRef.current.takePictureAsync({
        quality: 0.8,
        base64: false,
      });

      if (photo?.uri) {
        setPhotoUri(photo.uri);
        setPhase("preview");
      } else {
        throw new Error("No photo captured");
      }
    } catch (error) {
      console.error("Capture error:", error);
      setErrorMessage("Failed to capture photo. Please try again.");
      setPhase("error");
    }
  }, [canScan]);

  const handleConfirmPhoto = useCallback(async () => {
    if (!photoUri) return;
    const sourceContext = contestId ? scanContext() : undefined;
    const generation = intakeGeneration.current;
    const stillCurrent = () => !contestId || (intakeGeneration.current === generation && sourceContext === scanContext());
    if (!(await requestOCRConsent())) { setPhase("text-entry"); return; }
    if (!stillCurrent()) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setPhase("processing");
    setProgress(0);

    try {
      const result = await scanScorecard(photoUri, (p, msg) => {
        setProgress(p);
      }, isPartial ? undefined : requiredHoles);

      if (!stillCurrent()) return;
      if (result.players.length === 0) {
        throw new Error("No players detected in this scorecard.");
      }

      setProgress(100);
      posthog?.capture("scorecard_scan_processed", {
        player_count: result.players.length,
        has_contest_context: Boolean(contestId),
      });
      posthogAppLogger.scorecardScanCompleted({
        playerCount: result.players.length,
        hasContestContext: Boolean(contestId),
      });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setTimeout(() => {
        if (!stillCurrent()) return;
        router.push({
          pathname: reviewPathname,
          params: {
            contestId: contestId || "",
            groupId: groupId || "",
            photoUri: photoUri || "",
            scanData: JSON.stringify(result.players),
            ...(contestId ? { sourceContext } : {}),
          },
        });
      }, 500);
    } catch (error: any) {
      console.error("OCR error:", error);
      setErrorMessage(
        error.message || "Failed to read scorecard. Please try again."
      );
      setPhase("error");
    }
  }, [contestId, groupId, reviewPathname, router, photoUri, requiredHoles, isPartial, selectedContest, selectedRound]);

  const handleRetake = useCallback(() => {
    setPhotoUri(null);
    setPhase("ready");
    setErrorMessage(null);
  }, []);

  const toggleFlash = useCallback(() => {
    const modes: FlashOption[] = ["off", "on", "auto"];
    const idx = modes.indexOf(flashMode);
    setFlashMode(modes[(idx + 1) % modes.length]);
  }, [flashMode]);

  const toggleFacing = useCallback(() => {
    setFacing((f) => (f === "back" ? "front" : "back"));
  }, []);

  // Text entry does not use OCR or consume scan credits.
  if (phase === "text-entry" || OFFLINE_MODE || NATIVE_OCR_DISABLED || Platform.OS === "web") {
    return (
      <SafeScreen style={{ flex: 1, backgroundColor: COLORS.bg }}>
        <ScrollView contentContainerStyle={{ padding: 24, gap: 16 }} keyboardShouldPersistTaps="handled">
          <Pressable onPress={() => router.back()} accessibilityRole="button" style={{ minHeight: 44, alignSelf: "flex-start", justifyContent: "center" }}>
            <Text style={{ color: COLORS.primary }}>Go Back</Text>
          </Pressable>
          <Text style={{ ...TYPOGRAPHY.title, color: COLORS.text }}>Enter scorecard as text</Text>
          {NATIVE_OCR_DISABLED && (
            <Text testID="scan-unavailable-simulator" accessibilityRole="alert" style={{ color: COLORS.textDim }}>
              {NATIVE_OCR_DISABLED_MESSAGE}
            </Text>
          )}
          <Text style={{ color: COLORS.textDim }}>
            Paste one row per line, with a player name followed by scores. Separate cells with commas, tabs, or two or more spaces. Hole and Par rows are optional.
          </Text>
          <TextInput
            testID="scorecard-text-input"
            accessibilityLabel="Scorecard text"
            multiline
            value={scorecardText}
            onChangeText={(text) => { setScorecardText(text); setTextError(null); }}
            style={{ minHeight: 220, padding: 16, borderWidth: 1, borderColor: COLORS.textDim, borderRadius: RADII.lg, color: COLORS.text, textAlignVertical: "top" }}
          />
          {textError && <Text accessibilityRole="alert" style={{ color: COLORS.error }}>{textError}</Text>}
          <Pressable
            testID="parse-scorecard-button"
            accessibilityRole="button"
            onPress={() => {
              const startedAt = Date.now();
              void webAnalytics.capture("score_snap_started");
              const result = parseScoreGrid(textToGrid(scorecardText), undefined, "paste");
              if (result.players.length === 0) {
                setTextError("No players found. Enter a player name followed by scores on each row.");
                void webAnalytics.capture("score_snap_completed", { duration_ms: Date.now() - startedAt, success: false });
                void webAnalytics.capture("error_shown", { code: "scorecard_parse_failed" });
                return;
              }
              setTextError(null);
              void webAnalytics.capture("score_snap_completed", { duration_ms: Date.now() - startedAt, success: true });
              router.push({
                pathname: reviewPathname,
                params: { contestId: contestId || "", groupId: groupId || "", photoUri: "", scanData: JSON.stringify(isPartial ? result.players : applyCourseHoles(result.players, requiredHoles)), ...(contestId ? { sourceContext: scanContext() } : {}) },
              });
            }}
            style={{ backgroundColor: COLORS.primary, borderRadius: RADII.lg, padding: 16, alignItems: "center" }}
          >
            <Text style={{ fontFamily: FONTS.bold, color: COLORS.onPrimary }}>Parse Scorecard</Text>
          </Pressable>
        </ScrollView>
      </SafeScreen>
    );
  }

  if (!permission) return <View style={{ flex: 1, backgroundColor: COLORS.bg }} />;

  if (!permission.granted) {
    return (
      <SafeScreen
        style={{
          flex: 1,
          backgroundColor: COLORS.bg,
          alignItems: "center",
          justifyContent: "center",
          paddingHorizontal: 32,
        }}
      >
        <Camera size={48} color={COLORS.primary} />
        <Text
          style={{
            ...TYPOGRAPHY.title,
            color: COLORS.text,
            marginTop: 16,
            marginBottom: 8,
            textAlign: "center",
          }}
        >
          Camera Access Required
        </Text>
        <Text
          style={{
            fontSize: 14,
            fontFamily: FONTS.regular,
            color: COLORS.textDim,
            textAlign: "center",
            marginBottom: 24,
          }}
        >
          SnapScore needs camera access to scan golf scorecards.
        </Text>
        <Pressable
          onPress={requestPermission}
          style={{
            backgroundColor: COLORS.primary,
            borderRadius: RADII.lg,
            paddingHorizontal: 24,
            paddingVertical: 14,
            ...GLOW.primary,
          }}
        >
          <Text
            style={{
              fontFamily: FONTS.bold,
              fontSize: 15,
              color: COLORS.onPrimary,
            }}
          >
            Grant Camera Access
          </Text>
        </Pressable>
        <Pressable
          onPress={() => router.canGoBack() ? router.back() : router.replace("/")}
          style={{ marginTop: 16, padding: 8 }}
        >
          <Text
            style={{
              fontSize: 14,
              fontFamily: FONTS.medium,
              color: COLORS.textDim,
            }}
          >
            Go Back
          </Text>
        </Pressable>
      </SafeScreen>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: "#000" }}>
      {/* Camera — Ready State */}
      {phase === "ready" && (
        <CameraView
          ref={cameraRef}
          style={{ flex: 1 }}
          facing={facing}
          flash={flashMode as FlashMode}
        >
          {/* Header: Cancel + Flash */}
          <View
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              zIndex: 10,
              paddingTop: insets.top + 8,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                paddingHorizontal: 16,
                paddingVertical: 8,
              }}
            >
              {/* Cancel button */}
              <Pressable
                onPress={() => router.back()}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  backgroundColor: "rgba(0,0,0,0.5)",
                  borderRadius: RADII.md,
                  paddingHorizontal: 12,
                  paddingVertical: 8,
                }}
              >
                <X size={16} color={COLORS.text} />
                <Text
                  style={{
                    ...TYPOGRAPHY.labelSm,
                    color: COLORS.text,
                  }}
                >
                  CANCEL
                </Text>
              </Pressable>

              {/* Flash segmented control */}
              <View
                style={{
                  flexDirection: "row",
                  backgroundColor: "rgba(0,0,0,0.5)",
                  borderRadius: RADII.md,
                  overflow: "hidden",
                }}
              >
                {(["off", "on", "auto"] as FlashOption[]).map((mode) => (
                  <Pressable
                    key={mode}
                    onPress={() => setFlashMode(mode)}
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 8,
                      backgroundColor:
                        flashMode === mode
                          ? COLORS.surfaceHigh
                          : "transparent",
                    }}
                  >
                    <Text
                      style={{
                        ...TYPOGRAPHY.labelSm,
                        color:
                          flashMode === mode
                            ? COLORS.primary
                            : COLORS.textDim,
                      }}
                    >
                      {mode.toUpperCase()}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>
          </View>

          {/* Centered Camera Content */}
          <View
            style={{
              flex: 1,
              justifyContent: "center",
              alignItems: "center",
            }}
          >
            {/* Viewfinder Frame */}
            <View
              style={{
                width: FRAME_WIDTH,
                height: FRAME_HEIGHT,
                position: "relative",
              }}
            >
              {/* Green corner brackets */}
              {/* Top-left */}
              <View
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: CORNER_SIZE,
                  height: CORNER_SIZE,
                  borderTopWidth: CORNER_THICKNESS,
                  borderLeftWidth: CORNER_THICKNESS,
                  borderColor: COLORS.primary,
                  borderTopLeftRadius: 8,
                }}
              />
              {/* Top-right */}
              <View
                style={{
                  position: "absolute",
                  top: 0,
                  right: 0,
                  width: CORNER_SIZE,
                  height: CORNER_SIZE,
                  borderTopWidth: CORNER_THICKNESS,
                  borderRightWidth: CORNER_THICKNESS,
                  borderColor: COLORS.primary,
                  borderTopRightRadius: 8,
                }}
              />
              {/* Bottom-left */}
              <View
                style={{
                  position: "absolute",
                  bottom: 0,
                  left: 0,
                  width: CORNER_SIZE,
                  height: CORNER_SIZE,
                  borderBottomWidth: CORNER_THICKNESS,
                  borderLeftWidth: CORNER_THICKNESS,
                  borderColor: COLORS.primary,
                  borderBottomLeftRadius: 8,
                }}
              />
              {/* Bottom-right */}
              <View
                style={{
                  position: "absolute",
                  bottom: 0,
                  right: 0,
                  width: CORNER_SIZE,
                  height: CORNER_SIZE,
                  borderBottomWidth: CORNER_THICKNESS,
                  borderRightWidth: CORNER_THICKNESS,
                  borderColor: COLORS.primary,
                  borderBottomRightRadius: 8,
                }}
              />

              {/* Crosshair center */}
              <View
                style={{
                  position: "absolute",
                  top: "50%",
                  left: "50%",
                  marginLeft: -8,
                  marginTop: -8,
                  width: 16,
                  height: 16,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {/* Horizontal line */}
                <View
                  style={{
                    position: "absolute",
                    width: 16,
                    height: 1.5,
                    backgroundColor: COLORS.primary,
                    opacity: 0.6,
                  }}
                />
                {/* Vertical line */}
                <View
                  style={{
                    position: "absolute",
                    width: 1.5,
                    height: 16,
                    backgroundColor: COLORS.primary,
                    opacity: 0.6,
                  }}
                />
              </View>
            </View>

            {/* Text below frame */}
            <Text
              style={{
                fontSize: 18,
                fontFamily: FONTS.headline,
                color: COLORS.text,
                textAlign: "center",
                marginTop: 24,
              }}
            >
              Align your scorecard within the frame
            </Text>
            <Text
              style={{
                fontSize: 13,
                fontFamily: FONTS.regular,
                color: COLORS.textDim,
                textAlign: "center",
                marginTop: 6,
                paddingHorizontal: 40,
                lineHeight: 18,
              }}
            >
              Ensure scores are legible for high-accuracy processing. Avoid
              harsh glare.
            </Text>

            {/* Free scan badge — AUG-826: hidden while pro_enabled is off (scans are unlimited then). */}
            {proEnabled() && !isPro && (
              <View
                style={{
                  backgroundColor:
                    getRemainingFreeScans() > 0
                      ? COLORS.primary + "22"
                      : COLORS.warn + "22",
                  borderRadius: RADII.full,
                  paddingHorizontal: 14,
                  paddingVertical: 6,
                  marginTop: 12,
                }}
              >
                <Text
                  style={{
                    color:
                      getRemainingFreeScans() > 0
                        ? COLORS.primary
                        : COLORS.warn,
                    fontSize: 12,
                    fontFamily: FONTS.bold,
                  }}
                >
                  {getRemainingFreeScans() > 0
                    ? `${getRemainingFreeScans()} of 3 free scans left this month`
                    : "0 of 3 free scans left this month"}
                </Text>
              </View>
            )}
          </View>

          {/* Bottom Controls */}
          <SafeScreen
            edges={["bottom"]}
            style={{
              position: "absolute",
              bottom: 0,
              left: 0,
              right: 0,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                paddingHorizontal: 40,
                paddingBottom: 16,
                paddingTop: 12,
              }}
            >
              {/* Gallery thumbnail */}
              <Pressable
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: RADII.md,
                  backgroundColor: COLORS.surfaceHigh,
                  alignItems: "center",
                  justifyContent: "center",
                  overflow: "hidden",
                }}
              >
                <ImageIcon size={20} color={COLORS.textDim} />
              </Pressable>

              {/* Capture button: white circle with green ring */}
              <Pressable
                onPress={handleCapture}
                style={({ pressed }) => ({
                  width: 72,
                  height: 72,
                  borderRadius: 36,
                  borderWidth: 4,
                  borderColor: COLORS.primary,
                  alignItems: "center",
                  justifyContent: "center",
                  transform: [{ scale: pressed ? 0.95 : 1 }],
                })}
              >
                <View
                  style={{
                    width: 58,
                    height: 58,
                    borderRadius: 29,
                    backgroundColor: COLORS.text,
                  }}
                />
              </Pressable>

              {/* Camera flip */}
              <Pressable
                onPress={toggleFacing}
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: RADII.md,
                  backgroundColor: COLORS.surfaceHigh,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <SwitchCamera size={20} color={COLORS.textDim} />
              </Pressable>
            </View>
          </SafeScreen>
        </CameraView>
      )}

      {/* Capturing State */}
      {phase === "capturing" && (
        <View
          style={{
            flex: 1,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: COLORS.bg,
          }}
        >
          <View
            style={{
              width: 80,
              height: 80,
              borderRadius: 40,
              backgroundColor: COLORS.primary + "22",
              alignItems: "center",
              justifyContent: "center",
              marginBottom: 20,
              ...GLOW.primary,
            }}
          >
            <Camera size={36} color={COLORS.primary} />
          </View>
          <Text
            style={{
              fontSize: 18,
              fontFamily: FONTS.headline,
              color: COLORS.text,
            }}
          >
            Capturing...
          </Text>
          <Text
            style={{
              fontSize: 13,
              fontFamily: FONTS.regular,
              color: COLORS.textDim,
              marginTop: 4,
            }}
          >
            Hold steady
          </Text>
        </View>
      )}

      {/* Photo Preview */}
      {phase === "preview" && photoUri && (
        <View style={{ flex: 1, backgroundColor: COLORS.bg }}>
          <SafeScreen edges={["top"]}>
            <View
              style={{
                paddingHorizontal: 20,
                paddingTop: 8,
                paddingBottom: 12,
              }}
            >
              <Text
                style={{
                  fontSize: 18,
                  fontFamily: FONTS.headline,
                  color: COLORS.text,
                }}
              >
                Does this look right?
              </Text>
              <Text
                style={{
                  fontSize: 13,
                  fontFamily: FONTS.regular,
                  color: COLORS.textDim,
                  marginTop: 2,
                }}
              >
                Make sure all scores are visible and in focus
              </Text>
            </View>
          </SafeScreen>

          <View
            style={{
              flex: 1,
              marginHorizontal: 20,
              borderRadius: RADII.lg,
              overflow: "hidden",
            }}
          >
            <Image
              source={{ uri: photoUri }}
              style={{ flex: 1 }}
              resizeMode="contain"
            />
          </View>

          <SafeScreen edges={["bottom"]}>
            <View
              style={{
                flexDirection: "row",
                gap: 12,
                paddingHorizontal: 20,
                paddingTop: 16,
                paddingBottom: 12,
              }}
            >
              <Pressable
                onPress={handleRetake}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 6,
                  backgroundColor: COLORS.surfaceMid,
                  borderRadius: RADII.lg,
                  paddingVertical: 14,
                  paddingHorizontal: 20,
                }}
              >
                <RotateCcw size={18} color={COLORS.textDim} />
                <Text
                  style={{
                    color: COLORS.textDim,
                    fontFamily: FONTS.semibold,
                    fontSize: 15,
                  }}
                >
                  Retake
                </Text>
              </Pressable>
              <Pressable
                onPress={handleConfirmPhoto}
                style={{
                  flex: 1,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 6,
                  backgroundColor: COLORS.primary,
                  borderRadius: RADII.lg,
                  paddingVertical: 14,
                  ...GLOW.primary,
                }}
              >
                <Check size={18} color={COLORS.onPrimary} />
                <Text
                  style={{
                    color: COLORS.onPrimary,
                    fontFamily: FONTS.bold,
                    fontSize: 15,
                  }}
                >
                  Process Scores
                </Text>
              </Pressable>
            </View>
          </SafeScreen>
        </View>
      )}

      {/* Processing State */}
      {phase === "processing" && (
        <View
          style={{
            flex: 1,
            alignItems: "center",
            justifyContent: "center",
            paddingHorizontal: 48,
            backgroundColor: COLORS.bg,
          }}
        >
          <Text
            style={{
              fontSize: 18,
              fontFamily: FONTS.headline,
              color: COLORS.text,
              marginBottom: 20,
            }}
          >
            Processing Scorecard
          </Text>
          <View
            style={{
              width: "100%",
              height: 6,
              borderRadius: 3,
              backgroundColor: COLORS.surfaceHighest,
              overflow: "hidden",
              marginBottom: 12,
            }}
          >
            <View
              style={{
                height: "100%",
                width: `${progress}%`,
                borderRadius: 3,
                backgroundColor: COLORS.primary,
              }}
            />
          </View>
          <Text
            style={{
              fontSize: 13,
              fontFamily: FONTS.regular,
              color: COLORS.textDim,
            }}
          >
            {progress < 30
              ? "Detecting scorecard layout..."
              : progress < 60
              ? "Reading scores with AI..."
              : progress < 90
              ? "Validating data..."
              : "Almost done..."}
          </Text>
        </View>
      )}

      {/* Error State */}
      {phase === "error" && (
        <View
          style={{
            flex: 1,
            alignItems: "center",
            justifyContent: "center",
            paddingHorizontal: 32,
            backgroundColor: COLORS.bg,
          }}
        >
          <View
            style={{
              width: 72,
              height: 72,
              borderRadius: RADII.xl,
              backgroundColor: COLORS.error + "18",
              alignItems: "center",
              justifyContent: "center",
              marginBottom: 20,
            }}
          >
            <X size={32} color={COLORS.error} />
          </View>
          <Text
            style={{
              fontSize: 20,
              fontFamily: FONTS.headline,
              color: COLORS.text,
              textAlign: "center",
              marginBottom: 8,
            }}
          >
            Scan Failed
          </Text>
          <Text
            style={{
              fontSize: 14,
              fontFamily: FONTS.regular,
              color: COLORS.textDim,
              textAlign: "center",
              lineHeight: 20,
              marginBottom: 24,
            }}
          >
            {errorMessage || "Something went wrong. Please try again."}
          </Text>

          <Pressable
            onPress={handleRetake}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              backgroundColor: COLORS.primary,
              borderRadius: RADII.lg,
              paddingVertical: 14,
              paddingHorizontal: 24,
              ...GLOW.primary,
            }}
          >
            <RotateCcw size={18} color={COLORS.onPrimary} />
            <Text
              style={{
                color: COLORS.onPrimary,
                fontFamily: FONTS.bold,
                fontSize: 15,
              }}
            >
              Try Again
            </Text>
          </Pressable>

          <Pressable
            onPress={() => setPhase("text-entry")}
            style={{ marginTop: 16, padding: 8 }}
          >
            <Text
              style={{
                color: COLORS.textDim,
                fontSize: 14,
                fontFamily: FONTS.medium,
              }}
            >
              Enter scores manually instead
            </Text>
          </Pressable>
        </View>
      )}

      {/* Paywall State */}
      {phase === "paywall" && (
        <View
          style={{
            flex: 1,
            alignItems: "center",
            justifyContent: "center",
            paddingHorizontal: 32,
            backgroundColor: COLORS.bg,
          }}
        >
          <View
            style={{
              width: 72,
              height: 72,
              borderRadius: RADII.xl,
              backgroundColor: COLORS.gold + "22",
              alignItems: "center",
              justifyContent: "center",
              marginBottom: 20,
            }}
          >
            <Lock size={32} color={COLORS.gold} />
          </View>
          <Text
            style={{
              fontSize: 22,
              fontFamily: FONTS.headline,
              color: COLORS.text,
              textAlign: "center",
              marginBottom: 8,
            }}
          >
            Try Pro free for 7 days
          </Text>
          <Text
            style={{
              fontSize: 14,
              fontFamily: FONTS.regular,
              color: COLORS.textDim,
              textAlign: "center",
              lineHeight: 20,
              marginBottom: 28,
              paddingHorizontal: 12,
            }}
          >
            You've used your 3 free cloud scans this month. Upgrade to SnapScore Pro for
            unlimited AI-powered scanning plus all game modes.
          </Text>

          <Pressable
            onPress={() => {
              router.back();
              setTimeout(() => router.push("/paywall"), 100);
            }}
            style={{
              backgroundColor: COLORS.gold,
              borderRadius: RADII.lg,
              paddingVertical: 16,
              paddingHorizontal: 32,
              width: "100%",
              alignItems: "center",
              marginBottom: 12,
            }}
          >
            <Text
              style={{
                color: COLORS.onPrimary,
                fontFamily: FONTS.bold,
                fontSize: 16,
              }}
            >
              Upgrade to Pro
            </Text>
            <Text
              style={{
                color: COLORS.onPrimary + "88",
                fontSize: 12,
                fontFamily: FONTS.medium,
                marginTop: 2,
              }}
            >
              $3.99/mo or $24.99/yr
            </Text>
          </Pressable>

          <Pressable
            onPress={() => setPhase("text-entry")}
            style={{ padding: 12 }}
          >
            <Text
              style={{
                color: COLORS.textDim,
                fontSize: 14,
                fontFamily: FONTS.medium,
              }}
            >
              Enter scores manually instead
            </Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}
