import { showAlert } from "@/services/platform-alert";
import { SafeScreen } from "../src/ui/SafeScreen";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  settingsLayout,
  settingsSwitchProps,
  SETTINGS_SWITCH_CENTRE,
  settingsRowSurface,
  SETTINGS_VALUE_COLUMN,
  SETTINGS_SECTION_HEADER_MARGIN_TOP,
  SETTINGS_SCORING_HEADER_MARGIN_TOP,
} from "../src/ui/settings-layout";
import { useState, useCallback } from "react";
import {
  View,
  Text,
  ScrollView,
  Switch,
  Alert,
  Linking,
  Platform,
} from "react-native";
import { useRouter } from "expo-router";
import { APP_VERSION_LABEL } from "../src/config/app-version";
import {
  ChevronLeft,
  ChevronRight,
  Target,
  Eye,
  Camera,
  Bell,
  Shield,
  RotateCcw,
  LogOut,
  Trash2,
  Ruler,
  Hash,
  Gauge,
  Zap,
  Info,
  CreditCard,
  Trophy,
  HelpCircle,
} from "lucide-react-native";
import { COLORS, FONTS, TYPOGRAPHY, RADII } from "../src/ui/theme";
import { AnimatedPressable } from "../src/ui/AnimatedPressable";
import { performAccountDeletion } from "../src/services/account-deletion";
import { deleteServerAccount } from "../src/services/delete-account";
import { wipeLocalAccount } from "../src/stores/wipe-local-account";
import {
  useSettingsStore,
  ScoreFormat,
  DistanceUnit,
  DefaultTee,
} from "../src/stores/settings-store";
import { useAuthStore } from "../src/stores/auth-store";
import { restorePurchases } from "../src/services/purchases";
import { useScanStore } from "../src/stores/scan-store";
import { proEnabled, tdEnabled } from "../src/services/entitlements";
import { openSupport } from "../src/config/support-links";
import { PAYWALL_COPY as C } from "../src/ui/paywall-copy";
import { SUPPORT_BASE_URL } from "../src/config/support";

// ─── Reusable row components ──────────────────────────────────

const SETTINGS_ROW_SURFACE = settingsRowSurface(COLORS);

function SectionHeader({ title, marginTop = SETTINGS_SECTION_HEADER_MARGIN_TOP }: { title: string; marginTop?: number }) {
  return (
    <Text
      style={{
        fontSize: 12,
        fontFamily: FONTS.semibold,
        color: COLORS.primary,
        letterSpacing: 1.1,
        textTransform: "uppercase",
        marginTop,
        marginBottom: 10,
        marginLeft: 4,
      }}
    >
      {title}
    </Text>
  );
}

function ToggleRow({
  compact = false,
  icon,
  label,
  sublabel,
  value,
  onToggle,
}: {
  compact?: boolean;
  icon: React.ReactNode;
  label: string;
  sublabel?: string;
  value: boolean;
  onToggle: (v: boolean) => void;
}) {
  // Web keeps its own shape: the browser's switch input is already the one named, focusable
  // control, so the row around it is not a second one.
  if (Platform.OS === "web") {
    return (
      <View
        style={{
          ...SETTINGS_ROW_SURFACE,
          borderRadius: RADII.lg,
          paddingHorizontal: 16,
          paddingVertical: compact ? 2 : 14,
          minHeight: 44,
          marginBottom: 6,
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
        }}
      >
        {icon}
        <View style={{ flex: 1 }}>
          <Text style={{ fontFamily: FONTS.semibold, fontSize: 14, color: COLORS.text }}>{label}</Text>
          {sublabel && (
            <Text style={{ fontFamily: FONTS.regular, fontSize: 12, color: COLORS.textDim, marginTop: 2 }}>{sublabel}</Text>
          )}
        </View>
        <Switch
          {...settingsSwitchProps(Platform.OS, value, COLORS)}
          accessibilityLabel={label}
          accessibilityHint={sublabel}
          value={value}
          onValueChange={onToggle}
        />
      </View>
    );
  }
  // The whole row is the switch: a tap anywhere on it toggles, so the target is the row (44pt or
  // more), and assistive technology meets one named control. The native switch inside stays stock:
  // no size, no wrapper, nothing painted behind it.
  return (
    <AnimatedPressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityHint={sublabel}
      accessibilityState={{ checked: value }}
      onPress={() => onToggle(!value)}
      style={{
        ...SETTINGS_ROW_SURFACE,
        borderRadius: RADII.lg,
        paddingHorizontal: 16,
        paddingVertical: compact ? 2 : 14,
        minHeight: 44,
        marginBottom: 6,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
      }}
    >
      {icon}
      <View style={{ flex: 1 }}>
        <Text style={{ fontFamily: FONTS.semibold, fontSize: 14, color: COLORS.text }}>
          {label}
        </Text>
        {sublabel && (
          <Text
            style={{
              fontFamily: FONTS.regular,
              fontSize: 12,
              color: COLORS.textDim,
              marginTop: 2,
            }}
          >
            {sublabel}
          </Text>
        )}
      </View>
      <View style={SETTINGS_SWITCH_CENTRE}>
        <Switch
          {...settingsSwitchProps(Platform.OS, value, COLORS)}
          accessible={false}
          importantForAccessibility="no"
          accessibilityElementsHidden
          value={value}
          onValueChange={onToggle}
        />
      </View>
    </AnimatedPressable>
  );
}

function PickerRow({
  compact = false,
  icon,
  label,
  value,
  displayValue,
  options,
  onSelect,
}: {
  compact?: boolean;
  icon: React.ReactNode;
  label: string;
  value: string;
  displayValue: string;
  options: { value: string; label: string }[];
  onSelect: (v: string) => void;
}) {
  const handlePress = () => {
    showAlert(
      label,
      undefined,
      [
        ...options.map((opt) => ({
          text: opt.label,
          onPress: () => onSelect(opt.value),
          style: (opt.value === value ? "cancel" : "default") as "cancel" | "default",
        })),
        { text: "Cancel", style: "destructive" },
      ]
    );
  };

  return (
    <AnimatedPressable
      accessibilityRole="button"
      accessibilityLabel={Platform.OS === "web" ? `${label}, ${displayValue}` : label}
      accessibilityValue={{ text: displayValue }}
      onPress={handlePress}
      style={{
        ...SETTINGS_ROW_SURFACE,
        borderRadius: RADII.lg,
        paddingHorizontal: 16,
        paddingVertical: compact ? 8 : 14,
        minHeight: 44,
        marginBottom: 6,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
      }}
    >
      {icon}
      <Text style={{ fontFamily: FONTS.semibold, fontSize: 14, color: COLORS.text, flex: 1 }}>
        {label}
      </Text>
      <Text style={{ fontFamily: FONTS.medium, fontSize: 13, color: COLORS.primary, ...SETTINGS_VALUE_COLUMN }}>
        {displayValue}
      </Text>
      <ChevronRight size={14} color={COLORS.textDim} />
    </AnimatedPressable>
  );
}

function NumberRow({
  compact = false,
  icon,
  label,
  sublabel,
  value,
  onPress,
}: {
  compact?: boolean;
  icon: React.ReactNode;
  label: string;
  sublabel?: string;
  value: string | number;
  onPress: () => void;
}) {
  return (
    <AnimatedPressable
      accessibilityRole="button"
      accessibilityLabel={Platform.OS === "web" ? `${label}, ${value}` : label}
      accessibilityHint={sublabel}
      accessibilityValue={{ text: String(value) }}
      onPress={onPress}
      style={{
        ...SETTINGS_ROW_SURFACE,
        borderRadius: RADII.lg,
        paddingHorizontal: 16,
        paddingVertical: compact ? 2 : 14,
        minHeight: 44,
        marginBottom: 6,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
      }}
    >
      {icon}
      <View style={{ flex: 1 }}>
        <Text style={{ fontFamily: FONTS.semibold, fontSize: 14, color: COLORS.text }}>
          {label}
        </Text>
        {sublabel && (
          <Text style={{ fontFamily: FONTS.regular, fontSize: 12, color: COLORS.textDim, marginTop: 2 }}>
            {sublabel}
          </Text>
        )}
      </View>
      <Text style={{ fontFamily: FONTS.score, fontVariant: ['tabular-nums'], fontSize: 16, color: COLORS.primary, ...SETTINGS_VALUE_COLUMN }}>
        {value}
      </Text>
      <ChevronRight size={14} color={COLORS.textDim} />
    </AnimatedPressable>
  );
}

// ─── Main Settings Screen ─────────────────────────────────────

export default function SettingsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const L = settingsLayout(insets);
  const settings = useSettingsStore();
  const { user, signOut, isAnonymous } = useAuthStore();
  const tier = useScanStore((s) => s.tier);
  const [restoring, setRestoring] = useState(false);
  const [deleteArmed, setDeleteArmed] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const handleRestore = async () => {
    if (restoring) return;
    setRestoring(true);
    try {
      const restored = await restorePurchases();
      showAlert(C.restore, restored ? C.restored : C.nothing);
    } catch (error: unknown) {
      showAlert(C.subscription, error instanceof Error ? error.message || C.retry : C.retry);
    } finally {
      setRestoring(false);
    }
  };
  const confirmDeleteAccount = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      await performAccountDeletion({
        confirmed: true,
        deleteRemote: () => deleteServerAccount(),
        wipeLocal: () => wipeLocalAccount(),
      });
      router.replace("/onboarding");
    } catch {
      setDeleting(false);
      showAlert("Error", "Failed to delete account. Please try again.");
    }
  };

  const handleSignOut = () => {
    showAlert("Sign Out", "Are you sure you want to sign out?", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Sign Out",
        style: "destructive",
        onPress: () => {
          signOut();
          router.replace("/auth/sign-in");
        },
      },
    ]);
  };

  const handleResetDefaults = () => {
    showAlert(
      "Reset to Defaults",
      "This will reset all settings to their default values.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Reset",
          style: "destructive",
          onPress: () => settings.resetToDefaults(),
        },
      ]
    );
  };

  const handleEditNumber = (title: string, currentValue: number, onSave: (v: number) => void) => {
    Alert.prompt(
      title,
      title.includes("Handicap")
        ? `Current: ${currentValue >= 0 ? currentValue : "+" + Math.abs(currentValue)}\nUse negative numbers for plus handicaps (e.g. -2 for a +2)`
        : `Current: ${currentValue}`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Save",
          onPress: (text?: string) => {
            const num = parseFloat(text || "0");
            if (!isNaN(num)) onSave(num);
          },
        },
      ],
      "plain-text",
      String(currentValue)
    );
  };

  const scoreFormatLabel: Record<ScoreFormat, string> = {
    to_par: "To Par (+2, -1)",
    gross: "Gross (74, 82)",
    both: "Both",
  };

  const teeLabel: Record<DefaultTee, string> = {
    tips: "Tips / Championship",
    blue: "Blue",
    white: "White",
    red: "Red",
    forward: "Forward",
  };

  return (
    <SafeScreen style={{ flex: 1, backgroundColor: COLORS.bg }} edges={L.edges}>
      {/* Header */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: 16,
          paddingVertical: 12,
          gap: 12,
        }}
      >
        <AnimatedPressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => router.back()} style={{ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}>
          <ChevronLeft size={26} color={COLORS.text} />
        </AnimatedPressable>
        <Text style={{ ...TYPOGRAPHY.headline, color: COLORS.text, flex: 1 }}>Account settings</Text>
      </View>

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: L.scrollPaddingBottom }}
        showsVerticalScrollIndicator={false}
      >
        {/* ── Account ── */}
        <SectionHeader title="Account" />
        <View
          style={{
            ...SETTINGS_ROW_SURFACE,
            borderRadius: RADII.lg,
            padding: 16,
            marginBottom: 6,
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
          }}
        >
          <View
            style={{
              width: 40,
              height: 40,
              borderRadius: RADII.full,
              backgroundColor: COLORS.primary + "22",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Text style={{ fontFamily: FONTS.score, fontVariant: ['tabular-nums'], fontSize: 18, color: COLORS.primary }}>
              {(user?.name || "G")[0].toUpperCase()}
            </Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ fontFamily: FONTS.semibold, fontSize: 15, color: COLORS.text }}>
              {user?.name || "Golfer"}
            </Text>
            <Text style={{ fontFamily: FONTS.regular, fontSize: 12, color: COLORS.textDim }}>
              {user?.email || (isAnonymous ? "Guest account" : "No email")}
            </Text>
          </View>
          {user?.provider && (
            <View
              style={{
                backgroundColor: COLORS.surfaceHigh,
                borderRadius: RADII.md,
                paddingHorizontal: 8,
                paddingVertical: 4,
              }}
            >
              <Text style={{ fontFamily: FONTS.bold, fontSize: 10, color: COLORS.textDim, textTransform: "uppercase" }}>
                {user.provider}
              </Text>
            </View>
          )}
        </View>

        {/* Keep account deletion beside account details, not below preferences. */}
        {deleteArmed ? (
          <View
            style={{
              backgroundColor: COLORS.errorContainer + "22",
              borderRadius: RADII.lg,
              paddingHorizontal: 16,
              paddingVertical: 14,
              minHeight: 44,
              gap: 10,
            }}
          >
            <Text style={{ fontFamily: FONTS.semibold, fontSize: 14, color: COLORS.error }}>
              Delete your account?
            </Text>
            <Text style={{ fontFamily: FONTS.regular, fontSize: 12, color: COLORS.textDim }}>
              This permanently deletes your sign-in and the private scores, scans, and profile stored for you. In a shared round your name becomes "Deleted player" so the rest of the group keeps the round. This cannot be undone.
            </Text>
            <AnimatedPressable
              accessibilityRole="button"
              accessibilityLabel="Keep my account"
              disabled={deleting}
              accessibilityState={{ disabled: deleting }}
              onPress={() => { if (!deleting) setDeleteArmed(false); }}
              style={{
                borderRadius: RADII.lg,
                paddingVertical: 12,
                minHeight: 44,
                alignItems: "center",
                ...SETTINGS_ROW_SURFACE,
              }}
            >
              <Text style={{ fontFamily: FONTS.semibold, fontSize: 14, color: COLORS.text }}>
                Keep my account
              </Text>
            </AnimatedPressable>
            <AnimatedPressable
              accessibilityRole="button"
              accessibilityLabel={deleting ? "Deleting..." : "Yes, delete my account"}
              disabled={deleting}
              accessibilityState={{ disabled: deleting, busy: deleting }}
              onPress={confirmDeleteAccount}
              style={{
                borderRadius: RADII.lg,
                paddingVertical: 12,
                minHeight: 44,
                alignItems: "center",
                backgroundColor: COLORS.error,
                opacity: deleting ? 0.6 : 1,
              }}
            >
              <Text style={{ fontFamily: FONTS.semibold, fontSize: 14, color: "#fff" }}>
                {deleting ? "Deleting..." : "Yes, delete my account"}
              </Text>
            </AnimatedPressable>
          </View>
        ) : (
          <AnimatedPressable
            accessibilityRole="button"
          accessibilityLabel="Delete Account"
          onPress={() => setDeleteArmed(true)}
            style={{
              backgroundColor: COLORS.errorContainer + "22",
              borderRadius: RADII.lg,
              paddingHorizontal: 16,
              paddingVertical: 14,
              minHeight: 44,
              flexDirection: "row",
              alignItems: "center",
              gap: 12,
            }}
          >
            <Trash2 size={18} color={COLORS.error} />
            <View style={{ flex: 1 }}>
              <Text style={{ fontFamily: FONTS.semibold, fontSize: 14, color: COLORS.error }}>
                Delete Account
              </Text>
              <Text style={{ fontFamily: FONTS.regular, fontSize: 11, color: COLORS.textDim, marginTop: 2 }}>
                Permanently erase all data
              </Text>
            </View>
          </AnimatedPressable>
        )}

        {/* AUG-1369/AUG-1228: the whole Subscription group (Manage plan, the persistent Tournament
            Director entry, Restore purchases) is rendered lower — after Course & Play — so adding the
            TD row never pushes the first-paint-guarded Default Unit Amount / Distance Unit rows below
            the fold on any safe-area profile. See the "Subscription" section below. */}
        {/* Compact Scoring spacing keeps Distance Unit above the 15 Pro safe-area fold. */}
        {/* ── Scoring ── */}
        <SectionHeader title="Scoring" marginTop={SETTINGS_SCORING_HEADER_MARGIN_TOP} />

        <PickerRow
          compact
          icon={<Hash size={18} color={COLORS.textDim} />}
          label="Score Display"
          value={settings.scoreFormat}
          displayValue={scoreFormatLabel[settings.scoreFormat]}
          options={[
            { value: "to_par", label: "To Par (+2, -1)" },
            { value: "gross", label: "Gross (74, 82)" },
            { value: "both", label: "Both" },
          ]}
          onSelect={(v) => settings.updateSetting("scoreFormat", v as ScoreFormat)}
        />

        <ToggleRow
          compact
          icon={<Target size={18} color={COLORS.textDim} />}
          label="Show Net Scores"
          sublabel="Apply handicap strokes to displayed scores"
          value={settings.showNetScores}
          onToggle={(v) => settings.updateSetting("showNetScores", v)}
        />

        {Platform.OS === "ios" ? (
          <NumberRow
            compact
            icon={<Gauge size={18} color={COLORS.textDim} />}
            label="Default Unit Amount"
            sublabel="Starting unit amount for new contests"
            value={`$${settings.defaultBetUnit}`}
            onPress={() =>
              handleEditNumber("Default Unit Amount ($)", settings.defaultBetUnit, (v) =>
                settings.updateSetting("defaultBetUnit", v)
              )
            }
          />
        ) : (
          <NumberRow
            compact
            icon={<Gauge size={18} color={COLORS.textDim} />}
            label="Default Unit Amount"
            sublabel="Starting unit amount for new contests"
            value={`$${settings.defaultBetUnit}`}
            onPress={() => {}}
          />
        )}

        <ToggleRow
          compact
          icon={<Zap size={18} color={COLORS.textDim} />}
          label="Auto-Complete at 18"
          sublabel="Automatically finalize round after hole 18"
          value={settings.autoComplete18}
          onToggle={(v) => settings.updateSetting("autoComplete18", v)}
        />

        {/* ── Course & Play ── */}
        <SectionHeader title="Course & Play" marginTop={8} />

        <PickerRow
          icon={<Ruler size={18} color={COLORS.textDim} />}
          label="Distance Unit"
          value={settings.distanceUnit}
          displayValue={settings.distanceUnit === "yards" ? "Yards" : "Meters"}
          options={[
            { value: "yards", label: "Yards" },
            { value: "meters", label: "Meters" },
          ]}
          onSelect={(v) => settings.updateSetting("distanceUnit", v as DistanceUnit)}
        />

        <PickerRow
          icon={<Target size={18} color={COLORS.textDim} />}
          label="Default Tee"
          value={settings.defaultTee}
          displayValue={teeLabel[settings.defaultTee]}
          options={[
            { value: "tips", label: "Tips / Championship" },
            { value: "blue", label: "Blue" },
            { value: "white", label: "White" },
            { value: "red", label: "Red" },
            { value: "forward", label: "Forward" },
          ]}
          onSelect={(v) => settings.updateSetting("defaultTee", v as DefaultTee)}
        />

        {Platform.OS === "ios" && (
          <NumberRow
            icon={<Target size={18} color={COLORS.textDim} />}
            label="Default Handicap"
            value={settings.defaultHandicap}
            onPress={() =>
              handleEditNumber("Default Handicap", settings.defaultHandicap, (v) =>
                settings.updateSetting("defaultHandicap", Math.min(54, Math.max(-10, v)))
              )
            }
          />
        )}

        <ToggleRow
          icon={<Target size={18} color={COLORS.textDim} />}
          label="Gimmes"
          sublabel={settings.useGimmes ? `Within ${settings.gimmeDistance} feet` : "No gimmes — putt everything out"}
          value={settings.useGimmes}
          onToggle={(v) => settings.updateSetting("useGimmes", v)}
        />

        {/* ── Display ── */}
        <SectionHeader title="Display" />

        <ToggleRow
          icon={<Zap size={18} color={COLORS.textDim} />}
          label="Haptic Feedback"
          sublabel="Vibrate on score entry and actions"
          value={settings.hapticFeedback}
          onToggle={(v) => settings.updateSetting("hapticFeedback", v)}
        />

        <ToggleRow
          icon={<Eye size={18} color={COLORS.textDim} />}
          label="Show Hole Handicap"
          sublabel="Display hole difficulty index on scorecard"
          value={settings.showHoleHandicap}
          onToggle={(v) => settings.updateSetting("showHoleHandicap", v)}
        />

        <ToggleRow
          icon={<Ruler size={18} color={COLORS.textDim} />}
          label="Show Yardage"
          sublabel="Display hole yardage on scorecard"
          value={settings.showYardage}
          onToggle={(v) => settings.updateSetting("showYardage", v)}
        />

        <ToggleRow
          icon={<Eye size={18} color={COLORS.textDim} />}
          label="Compact Leaderboard"
          sublabel="Denser layout for large groups"
          value={settings.compactLeaderboard}
          onToggle={(v) => settings.updateSetting("compactLeaderboard", v)}
        />

        {/* ── OCR / Scanning ── */}
        <SectionHeader title="Scanning" />

        <ToggleRow
          icon={<Camera size={18} color={COLORS.textDim} />}
          label="Cloud OCR consent"
          sublabel="Scorecard photos are sent to Anthropic (Claude), an AI service, to read your scores. Turn off to withdraw consent."
          value={settings.ocrConsent === true}
          onToggle={(v) => settings.updateSetting("ocrConsent", v)}
        />

        <ToggleRow
          icon={<Camera size={18} color={COLORS.textDim} />}
          label="Auto Claude Vision"
          sublabel="Use AI fallback when on-device OCR is uncertain"
          value={settings.autoClaude}
          onToggle={(v) => settings.updateSetting("autoClaude", v)}
        />

        <ToggleRow
          icon={<Camera size={18} color={COLORS.textDim} />}
          label="Confirm Before Import"
          sublabel="Review scanned scores before adding to contest"
          value={settings.confirmBeforeImport}
          onToggle={(v) => settings.updateSetting("confirmBeforeImport", v)}
        />

        {/* ── Notifications ── */}
        <SectionHeader title="Notifications" />

        <ToggleRow
          icon={<Bell size={18} color={COLORS.textDim} />}
          label="Round Reminders"
          sublabel="Get reminded to finish incomplete rounds"
          value={settings.roundReminders}
          onToggle={(v) => settings.updateSetting("roundReminders", v)}
        />

        <ToggleRow
          icon={<Bell size={18} color={COLORS.textDim} />}
          label="Settlement Reminders"
          sublabel="Reminders for unsettled rounds"
          value={settings.settlementReminders}
          onToggle={(v) => settings.updateSetting("settlementReminders", v)}
        />

        {/* ── Privacy ── */}
        <SectionHeader title="Privacy and data" />

        <ToggleRow
          icon={<Shield size={18} color={COLORS.textDim} />}
          label="Share Statistics"
          sublabel="Allow friends to see your stats"
          value={settings.shareStatistics}
          onToggle={(v) => settings.updateSetting("shareStatistics", v)}
        />

        <ToggleRow
          icon={<Shield size={18} color={COLORS.textDim} />}
          label="Show in Leaderboards"
          sublabel="Appear in group leaderboards"
          value={settings.showInLeaderboards}
          onToggle={(v) => settings.updateSetting("showInLeaderboards", v)}
        />

        {/* AUG-1369: Subscription management lives here, below the Scoring/Course & Play rows the
            first-paint fold guard protects (AUG-1228), so the persistent Tournament Director entry
            never pushes Default Unit Amount / Distance Unit under the fold on any profile. */}
        <SectionHeader title="Subscription" />
        {/* Keep plan management for existing subscribers while the Pro upgrade path is dormant. */}
        {(proEnabled() || tier === "pro" || tier === "td") && (
          <NumberRow icon={<CreditCard size={18} color={COLORS.textDim} />} label="Manage plan" value={C[tier]} onPress={() => router.push("/paywall")} />
        )}
        {/* Tournament Director is the only live IAP, so it must stay discoverable even while the Pro
            upgrade path is dormant. Without a persistent entry here a free user has no route to the
            TD paywall outside the contest-edit flow (owner smoke test, t1544u). Shown to every
            non-TD tier; TD subscribers manage it via "Manage plan" above. This does not reintroduce
            a dormant-Pro surface (AUG-1263): it targets the TD paywall, where the Pro row stays
            hidden while pro_enabled is off. This release ships free (AUG-1601): the row is shown
            only when td_enabled is on, so the default build has no Tournament Director entry. */}
        {tdEnabled() && tier !== "td" && (
          <AnimatedPressable accessibilityRole="button" accessibilityLabel={C.td} accessibilityHint={C.tdBodyNoPro} onPress={() => router.push("/paywall?tier=td")}
            style={{ minHeight: 44, ...SETTINGS_ROW_SURFACE, borderRadius: RADII.lg, paddingVertical: 10, paddingHorizontal: 16, flexDirection: "row", alignItems: "center", gap: 12 }}>
            <Trophy size={18} color={COLORS.primary} />
            <View style={{ flex: 1 }}>
              <Text style={{ fontFamily: FONTS.semibold, fontSize: 14, color: COLORS.text }}>{C.td}</Text>
              <Text style={{ fontFamily: FONTS.regular, fontSize: 12, color: COLORS.textDim, marginTop: 2 }}>{C.tdBodyNoPro}</Text>
            </View>
            <ChevronRight size={14} color={COLORS.textDim} />
          </AnimatedPressable>
        )}
        <AnimatedPressable accessibilityRole="button" accessibilityLabel="Restore purchases" disabled={restoring} accessibilityState={{ disabled: restoring }} onPress={handleRestore}
          style={{ minHeight: 44, ...SETTINGS_ROW_SURFACE, borderRadius: RADII.lg, padding: 16, flexDirection: "row", alignItems: "center", gap: 12 }}>
          <RotateCcw size={18} color={COLORS.textDim} />
          <Text style={{ flex: 1, fontFamily: FONTS.semibold, fontSize: 14, color: COLORS.text }}>Restore purchases</Text>
          <ChevronRight size={14} color={COLORS.textDim} />
        </AnimatedPressable>

        <SectionHeader title="Help" />
        <AnimatedPressable accessibilityRole="button" accessibilityLabel="Contact support" onPress={openSupport}
          style={{ minHeight: 44, ...SETTINGS_ROW_SURFACE, borderRadius: RADII.lg, padding: 16, flexDirection: "row", alignItems: "center", gap: 12 }}>
          <HelpCircle size={18} color={COLORS.textDim} />
          <Text style={{ flex: 1, fontFamily: FONTS.semibold, fontSize: 14, color: COLORS.text }}>Contact support</Text>
          <ChevronRight size={14} color={COLORS.textDim} />
        </AnimatedPressable>

        {/* ── About & Actions ── */}
        <SectionHeader title="About" />

        <AnimatedPressable
          accessibilityRole="button"
          accessibilityLabel="Privacy Policy"
          onPress={() => Linking.openURL(SUPPORT_BASE_URL + "/privacy")}
          style={{
            ...SETTINGS_ROW_SURFACE,
            borderRadius: RADII.lg,
            paddingHorizontal: 16,
            paddingVertical: 14,
            minHeight: 44,
            marginBottom: 6,
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
          }}
        >
          <Info size={18} color={COLORS.textDim} />
          <Text style={{ fontFamily: FONTS.semibold, fontSize: 14, color: COLORS.text, flex: 1 }}>
            Privacy Policy
          </Text>
          <ChevronRight size={14} color={COLORS.textDim} />
        </AnimatedPressable>

        <AnimatedPressable
          accessibilityRole="button"
          accessibilityLabel="Terms of Service"
          onPress={() => Linking.openURL(SUPPORT_BASE_URL + "/terms")}
          style={{
            ...SETTINGS_ROW_SURFACE,
            borderRadius: RADII.lg,
            paddingHorizontal: 16,
            paddingVertical: 14,
            minHeight: 44,
            marginBottom: 6,
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
          }}
        >
          <Info size={18} color={COLORS.textDim} />
          <Text style={{ fontFamily: FONTS.semibold, fontSize: 14, color: COLORS.text, flex: 1 }}>
            Terms of Service
          </Text>
          <ChevronRight size={14} color={COLORS.textDim} />
        </AnimatedPressable>

        <View
          style={{
            ...SETTINGS_ROW_SURFACE,
            borderRadius: RADII.lg,
            paddingHorizontal: 16,
            paddingVertical: 14,
            minHeight: 44,
            marginBottom: 6,
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
          }}
        >
          <Info size={18} color={COLORS.textDim} />
          <Text style={{ fontFamily: FONTS.semibold, fontSize: 14, color: COLORS.text, flex: 1 }}>
            Version
          </Text>
          <Text style={{ fontFamily: FONTS.medium, fontSize: 13, color: COLORS.textDim }}>
            {APP_VERSION_LABEL}
          </Text>
        </View>

        {/* Reset & Sign Out */}
        <View style={{ marginTop: 24, gap: 8, marginBottom: 20 }}>
          <AnimatedPressable
            accessibilityRole="button"
            accessibilityLabel="Reset to Defaults"
            onPress={handleResetDefaults}
            style={{
              ...SETTINGS_ROW_SURFACE,
              borderRadius: RADII.lg,
              paddingHorizontal: 16,
              paddingVertical: 14,
              minHeight: 44,
              flexDirection: "row",
              alignItems: "center",
              gap: 12,
            }}
          >
            <RotateCcw size={18} color={COLORS.warn} />
            <Text style={{ fontFamily: FONTS.semibold, fontSize: 14, color: COLORS.warn }}>
              Reset to Defaults
            </Text>
          </AnimatedPressable>

          <AnimatedPressable
            accessibilityRole="button"
            accessibilityLabel="Sign Out"
            onPress={handleSignOut}
            style={{
              backgroundColor: COLORS.errorContainer + "44",
              borderRadius: RADII.lg,
              paddingHorizontal: 16,
              paddingVertical: 14,
              minHeight: 44,
              flexDirection: "row",
              alignItems: "center",
              gap: 12,
            }}
          >
            <LogOut size={18} color={COLORS.error} />
            <Text style={{ fontFamily: FONTS.semibold, fontSize: 14, color: COLORS.error }}>
              Sign Out
            </Text>
          </AnimatedPressable>

        </View>
      </ScrollView>
    </SafeScreen>
  );
}
