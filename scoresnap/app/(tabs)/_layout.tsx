import { Tabs } from "expo-router";
import { Platform, View, StyleSheet } from "react-native";
import { Home, Trophy, User } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { COLORS, FONTS } from "../../src/ui/theme";
import { tabBarHeight } from "../../src/ui/tab-bar-metrics";
import { LEAGUES_ENABLED } from "../../src/config/features";

export default function TabLayout() {
  const insets = useSafeAreaInsets();

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarStyle: {
          position: "absolute",
          bottom: 0,
          left: 0,
          right: 0,
          backgroundColor: COLORS.bg,
          borderTopWidth: 0,
          paddingBottom: Math.max(insets.bottom, 8),
          paddingTop: 10,
          height: tabBarHeight(insets.bottom),
          shadowColor: COLORS.primary,
          shadowOffset: { width: 0, height: -4 },
          shadowOpacity: 0,
          shadowRadius: 24,
          elevation: 0,
        },
        tabBarActiveTintColor: COLORS.primary,
        tabBarInactiveTintColor: COLORS.textDim,
        tabBarIconStyle: { width: "100%", height: 20 },
        tabBarLabelStyle: {
          fontFamily: FONTS.semibold,
          fontSize: 12,
          lineHeight: 15,
          flexShrink: 0,
          marginTop: 1,
        },
        tabBarItemStyle: {
          paddingTop: 2,
          // React Navigation applies margins to the outer tab wrappers, so
          // adjacent Android pressables no longer share a hit-region edge.
          // Symmetric 5dp margins give a 10dp gap without shifting tab centers.
          ...(Platform.OS === "android" ? { marginHorizontal: 5 } : {}),
        },
        tabBarBackground: () => (
          <View
            style={{
              ...StyleSheet.absoluteFillObject,
              borderTopWidth: 1,
              borderTopColor: COLORS.outline,
              backgroundColor: COLORS.bg,

              overflow: "hidden",
            }}
          />
        ),
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: "Home",
          tabBarIcon: ({ color, focused }) => (
            <View style={{ width: "100%", alignItems: "center" }}>
              {focused && <View style={{ position: "absolute", top: -10, left: 5, right: 5, height: 2, backgroundColor: COLORS.primary }} />}
              <Home size={20} strokeWidth={focused ? 2.4 : 1.6} color={color} />
            </View>
          ),
        }}
      />
      <Tabs.Screen
        name="contests"
        options={{
          title: "Contests",
          tabBarIcon: ({ color, focused }) => (
            <View style={{ width: "100%", alignItems: "center" }}>
              {focused && <View style={{ position: "absolute", top: -10, left: 5, right: 5, height: 2, backgroundColor: COLORS.primary }} />}
              <Trophy size={20} strokeWidth={focused ? 2.4 : 1.6} color={color} />
            </View>
          ),
        }}
      />
      <Tabs.Screen
        name="profile"
        options={{
          title: "Profile",
          tabBarIcon: ({ color, focused }) => (
            <View style={{ width: "100%", alignItems: "center" }}>
              {focused && <View style={{ position: "absolute", top: -10, left: 5, right: 5, height: 2, backgroundColor: COLORS.primary }} />}
              <User size={20} strokeWidth={focused ? 2.4 : 1.6} color={color} />
            </View>
          ),
        }}
      />
      <Tabs.Screen name="leagues" options={{ href: LEAGUES_ENABLED ? "/leagues" : null }} />
    </Tabs>
  );
}
