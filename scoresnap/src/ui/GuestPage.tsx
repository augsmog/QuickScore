import type { ReactNode } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeScreen } from './SafeScreen';
import { COLORS, FONTS } from './theme';

/** The guest app uses the same masthead on code entry, scorer links and spectator links. */
export function GuestPage({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return <SafeScreen style={styles.page}>
    <ScrollView contentContainerStyle={[styles.content, wide && styles.wide]} keyboardShouldPersistTaps="handled">
      <View style={styles.masthead}><Text style={styles.brand}>SnapScore</Text></View>
      {children}
    </ScrollView>
  </SafeScreen>;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: COLORS.bg },
  content: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 48, maxWidth: 640, width: '100%', alignSelf: 'center', gap: 15 },
  wide: { maxWidth: 800 },
  masthead: { borderBottomWidth: 1, borderColor: COLORS.sheetBorder, paddingVertical: 12, marginBottom: 5 },
  brand: { fontFamily: FONTS.display, fontSize: 20, letterSpacing: 1.5, textTransform: 'uppercase', color: COLORS.primary },
});

export const guestStyles = StyleSheet.create({
  title: { fontFamily: FONTS.display, fontSize: 38, lineHeight: 43, letterSpacing: -1.5, color: COLORS.text },
  note: { fontFamily: FONTS.regular, fontSize: 16, lineHeight: 23, color: COLORS.textDim },
  button: { minHeight: 52, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center', borderRadius: 9, borderWidth: 1, borderColor: '#12432c', backgroundColor: COLORS.primary },
  buttonText: { fontFamily: FONTS.semibold, fontSize: 18, color: COLORS.onPrimary },
  error: { fontFamily: FONTS.semibold, fontSize: 16, lineHeight: 24, color: '#65334d' },
  nudge: { fontFamily: FONTS.regular, fontSize: 15, lineHeight: 22, borderTopWidth: 1, borderTopColor: COLORS.sheetBorder, paddingTop: 16, color: COLORS.textDim, marginTop: 12 },
});
