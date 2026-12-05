import { useEffect } from "react";
import { BackHandler, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { Contest } from "../stores/contest-store";
import { OnlineSyncPanel } from "./OnlineSyncPanel";
import { LiveShare } from "./LiveShare";
import { WebLinks } from "./WebLinks";
import { EndRoundAction } from "./EndRoundAction";
import { COLORS, FONTS, RADII } from "./theme";

// The sheet stays mounted while hidden so an open Online sync session keeps
// pulling guest scores, as when these panels sat inline above the scorecard.
// Hidden means display: none, so it is out of
// layout, touch and the accessibility tree.
export function RoundStatusSheet({ contest, visible, onClose }: {
  contest: Contest;
  visible: boolean;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  useEffect(() => {
    if (!visible || Platform.OS !== "android") return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => { onClose(); return true; });
    return () => sub.remove();
  }, [visible, onClose]);
  const ended = contest.completionReason === "ended_early";
  const roundAction = visible && <EndRoundAction contest={contest} onRoundChanged={onClose} onReviewHole={onClose} />;
  return (
    <View pointerEvents={visible ? "auto" : "none"}
      style={[StyleSheet.absoluteFill, { zIndex: 50, elevation: 50, justifyContent: "flex-end",
        backgroundColor: COLORS.sheetScrim, display: visible ? "flex" : "none" }]}>
      <Pressable accessibilityRole="button" accessibilityLabel="Close round status"
        onPress={onClose} style={{ flex: 1 }} />
      <View testID="round-status-sheet" accessibilityViewIsModal
        style={{ backgroundColor: COLORS.bg, borderTopWidth: 2, borderTopColor: COLORS.primary, borderTopLeftRadius: RADII.xl,
          borderTopRightRadius: RADII.xl, padding: 20, paddingBottom: Math.max(20, insets.bottom), maxHeight: "85%" }}>
        <Text accessibilityRole="header" style={{ fontFamily: FONTS.headline, fontSize: 24, color: COLORS.text, marginBottom: 16 }}>
          Round status
        </Text>
        <ScrollView>
          {ended && roundAction}
          <OnlineSyncPanel contest={contest} />
          <LiveShare contest={contest} />
          <WebLinks contest={contest} />
          {!ended && roundAction}
        </ScrollView>
        <Pressable testID="round-status-done" accessibilityRole="button" onPress={onClose}
          style={{ minHeight: 52, width: "100%", backgroundColor: COLORS.primary,
            borderRadius: RADII.md, alignItems: "center", justifyContent: "center", marginTop: 16 }}>
          <Text style={{ fontFamily: FONTS.bold, fontSize: 16, color: COLORS.onPrimary }}>Done</Text>
        </Pressable>
      </View>
    </View>
  );
}
