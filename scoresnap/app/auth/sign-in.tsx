import { showAlert } from "@/services/platform-alert";
import { SafeScreen } from "../../src/ui/SafeScreen";
import { CROSS_DEVICE_SHARING_ENABLED } from "../../src/config/features";
import { GOOGLE_CLIENT_ID, GOOGLE_SIGN_IN_AVAILABLE } from "../../src/config/google-sign-in";
import { SUPPORT_BASE_URL } from "../../src/config/support";
import { useState } from "react";
import { signInTopSpace } from "../../src/ui/sign-in-layout";
import {
  View,
  Text,
  Pressable,
  Platform,
  Alert,
  ActivityIndicator,
  TextInput,
  Linking,
  KeyboardAvoidingView,
  ScrollView,
  useWindowDimensions,
} from "react-native";
import { useRouter } from "expo-router";
import * as AppleAuthentication from "expo-apple-authentication";
import * as Crypto from "expo-crypto";
import * as AuthSession from "expo-auth-session";
import * as WebBrowser from "expo-web-browser";
import { GOOGLE_DISCOVERY, GoogleSignInError, signInWithGoogleFlow, type GoogleDeps } from "../../src/services/google-sign-in";

// The return address Google sends the user back to uses the app's bundle id (app.json).
const GOOGLE_BUNDLE_ID = "com.scoresnap.app";
import { COLORS, FONTS, RADII } from "../../src/ui/theme";
import { useAuthStore } from "../../src/stores/auth-store";
import { AnimatedPressable } from "../../src/ui/AnimatedPressable";

WebBrowser.maybeCompleteAuthSession();

// What the Google flow needs from the device. The flow itself is src/services/google-sign-in.ts.
const googleDeps: GoogleDeps = {
  randomNonce: () => Crypto.randomUUID(),
  sha256: (text) => Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, text),
  request: ({ clientId, scopes, redirectUri, nonce }) => {
    const request = new AuthSession.AuthRequest({ clientId, scopes, redirectUri, usePKCE: true, responseType: AuthSession.ResponseType.Code, extraParams: { nonce } });
    return { prompt: () => request.promptAsync(GOOGLE_DISCOVERY), codeVerifier: () => request.codeVerifier };
  },
  exchange: ({ clientId, code, redirectUri, codeVerifier }) =>
    AuthSession.exchangeCodeAsync({ clientId, code, redirectUri, extraParams: { code_verifier: codeVerifier } }, GOOGLE_DISCOVERY),
};

type AuthMode = "options" | "signup" | "signin";

export default function SignInScreen() {
  const router = useRouter();
  const { height: windowHeight } = useWindowDimensions();
  const {
    signInWithApple,
    signInWithGoogle,
    signUpWithEmail,
    signInWithEmail,
    skipSignIn,
    isLoading,
  } = useAuthStore();

  const [mode, setMode] = useState<AuthMode>("options");
  const [error, setError] = useState<string | null>(null);

  // Email/password form state
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  // ─── Apple Sign-In ───
  const handleAppleSignIn = async () => {
    try {
      setError(null);
      const rawNonce = Crypto.getRandomBytes(16).reduce(
        (acc, byte) => acc + byte.toString(16).padStart(2, "0"),
        ""
      );
      const hashedNonce = await Crypto.digestStringAsync(
        Crypto.CryptoDigestAlgorithm.SHA256,
        rawNonce
      );

      const credential = await AppleAuthentication.signInAsync({
        requestedScopes: [
          AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
          AppleAuthentication.AppleAuthenticationScope.EMAIL,
        ],
        nonce: hashedNonce,
      });

      if (credential.identityToken) {
        await signInWithApple(credential.identityToken, rawNonce);
        router.replace("/(tabs)");
      }
    } catch (e: any) {
      if (e.code === "ERR_REQUEST_CANCELED") return;
      if (
        e.message?.includes("unknown reason") ||
        e.code === "ERR_CANCELED"
      ) {
        setError(
          "Apple Sign-In requires a production build. Tap 'Skip for now' to continue."
        );
      } else {
        setError("Apple Sign-In failed. Please try again.");
      }
      console.warn("Apple sign-in error:", e);
    }
  };

  // ─── Google Sign-In ───
  const handleGoogleSignIn = async () => {
    try {
      setError(null);

      if (!GOOGLE_CLIENT_ID) {
        showAlert(
          "Google Sign-In",
          "Google Sign-In is not yet configured. Please use Apple Sign-In or create an account with email."
        );
        return;
      }

      const result = await signInWithGoogleFlow(GOOGLE_CLIENT_ID, GOOGLE_BUNDLE_ID, googleDeps);
      // Closing Google's sheet is a choice: stay on this screen and say nothing.
      if (result.status === "cancelled") return;
      await signInWithGoogle(result.idToken, result.accessToken, result.nonce);
      router.replace("/(tabs)");
    } catch (e: any) {
      setError(e instanceof GoogleSignInError ? e.message : "Google could not sign you in. Try again, or use Apple or email.");
      console.warn("Google sign-in error:", e instanceof GoogleSignInError ? e.reason : e);
    }
  };

  // ─── Email/Password ───
  const handleEmailSignUp = async () => {
    setError(null);
    if (!firstName.trim()) {
      setError("Please enter your first name.");
      return;
    }
    if (!email.trim() || !email.includes("@")) {
      setError("Please enter a valid email address.");
      return;
    }
    if (password.length < 6) {
      setError("Password must be at least 6 characters.");
      return;
    }

    try {
      await signUpWithEmail(
        email.trim(),
        password,
        firstName.trim(),
        lastName.trim()
      );
      router.replace("/(tabs)");
    } catch (e: any) {
      setError(e?.message || "Sign up failed. Please try again.");
    }
  };

  const handleEmailSignIn = async () => {
    setError(null);
    if (!email.trim() || !email.includes("@")) {
      setError("Please enter a valid email address.");
      return;
    }
    if (!password) {
      setError("Please enter your password.");
      return;
    }

    try {
      await signInWithEmail(email.trim(), password);
      router.replace("/(tabs)");
    } catch (e: any) {
      setError(e?.message || "Sign in failed. Please try again.");
    }
  };


  // ─── Render ───
  return (
    <SafeScreen style={{ flex: 1, backgroundColor: COLORS.bg }}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
      >
        <ScrollView
          contentContainerStyle={{
            flexGrow: 1,
            justifyContent: "flex-start",
            paddingTop: signInTopSpace(windowHeight),
            paddingBottom: 24,
            paddingHorizontal: 32,
          }}
          keyboardShouldPersistTaps="handled"
        >
          {/* Logo */}
          <View style={{ alignItems: "center", marginBottom: 40 }}>
            <Text
              style={{
                fontFamily: FONTS.headline,
                fontSize: 14,
                color: COLORS.text,
                textTransform: "uppercase",
                letterSpacing: 3,
                marginBottom: 8,
              }}
            >
              SNAPSCORE
            </Text>
            <Text
              style={{
                fontFamily: FONTS.regular,
                color: COLORS.textDim,
                fontSize: 15,
                textAlign: "center",
              }}
            >
              Scan. Score. Settle.
            </Text>
          </View>

          {/* ═══ Options Mode ═══ */}
          {mode === "options" && (
            <View style={{ gap: 12 }}>
              {/* Apple Sign-In */}
              {Platform.OS === "ios" && (
                <AnimatedPressable
                  onPress={handleAppleSignIn}
                  disabled={isLoading}
                  style={{
                    backgroundColor: "#fff",
                    borderRadius: RADII.lg,
                    paddingVertical: 16,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 10,
                    opacity: isLoading ? 0.6 : 1,
                  }}
                >
                  <Text
                    style={{
                      color: "#000",
                      fontFamily: FONTS.bold,
                      fontSize: 16,
                      flexShrink: 1,
                      textAlign: "center",
                    }}
                  >
                    Continue with Apple
                  </Text>
                </AnimatedPressable>
              )}

              {/* Google Sign-In: only in a build that has a Google client id. */}
              {GOOGLE_SIGN_IN_AVAILABLE && (
              <AnimatedPressable
                testID="sign-in-google"
                onPress={handleGoogleSignIn}
                disabled={isLoading}
                style={{
                  backgroundColor: COLORS.surfaceMid,
                  borderColor: COLORS.border,
                  borderWidth: 1,
                  borderRadius: RADII.lg,
                  paddingVertical: 16,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 10,
                  opacity: isLoading ? 0.6 : 1,
                }}
              >
                <Text style={{ fontSize: 18, fontFamily: FONTS.bold, color: COLORS.text }}>
                  G
                </Text>
                <Text
                  style={{
                    color: COLORS.text,
                    fontFamily: FONTS.bold,
                    fontSize: 16,
                    flexShrink: 1,
                    textAlign: "center",
                  }}
                >
                  Continue with Google
                </Text>
              </AnimatedPressable>
              )}

              {/* Divider */}
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 12,
                  marginVertical: 4,
                }}
              >
                <View
                  style={{
                    flex: 1,
                    height: 1,
                    backgroundColor: COLORS.border,
                  }}
                />
                <Text
                  style={{
                    fontFamily: FONTS.medium,
                    fontSize: 12,
                    color: COLORS.textDim,
                  }}
                >
                  or
                </Text>
                <View
                  style={{
                    flex: 1,
                    height: 1,
                    backgroundColor: COLORS.border,
                  }}
                />
              </View>

              {/* Create Account with Email */}
              <AnimatedPressable
                onPress={() => setMode("signup")}
                style={{
                  backgroundColor: COLORS.primary,
                  borderRadius: RADII.lg,
                  paddingVertical: 16,
                  alignItems: "center",
                }}
              >
                <Text
                  style={{
                    color: COLORS.onPrimary,
                    fontFamily: FONTS.bold,
                    fontSize: 16,
                  }}
                >
                  Create Account
                </Text>
              </AnimatedPressable>

              {/* Sign in link */}
              <Pressable
                onPress={() => setMode("signin")}
                accessibilityRole="button"
                style={{ alignItems: "center", justifyContent: "center", minHeight: 44 }}
              >
                <Text
                  style={{
                    fontFamily: FONTS.medium,
                    fontSize: 14,
                    color: COLORS.primary,
                  }}
                >
                  Already have an account? Sign in
                </Text>
              </Pressable>

              {CROSS_DEVICE_SHARING_ENABLED && (
                <Pressable
                  testID="sign-in-join-code"
                  accessibilityRole="button"
                  onPress={() => router.push("/join/enter")}
                  style={{ alignItems: "center", justifyContent: "center", minHeight: 44 }}
                >
                  <Text
                    style={{
                      fontFamily: FONTS.medium,
                      fontSize: 14,
                      color: COLORS.primary,
                    }}
                  >
                    Join with code
                  </Text>
                </Pressable>
              )}
            </View>
          )}

          {/* ═══ Sign Up Form ═══ */}
          {mode === "signup" && (
            <View style={{ gap: 12 }}>
              <View style={{ flexDirection: "row", gap: 12 }}>
                <TextInput
                  value={firstName}
                  onChangeText={setFirstName}
                  accessibilityLabel="First name"
                  placeholder="First name"
                  placeholderTextColor={COLORS.textDim}
                  autoCapitalize="words"
                  style={{
                    flex: 1,
                    backgroundColor: COLORS.inputBg,
                  borderWidth: 1,
                  borderColor: COLORS.outline,
                    borderRadius: RADII.md,
                    paddingHorizontal: 16,
                    paddingVertical: 14,
                    fontSize: 15,
                    fontFamily: FONTS.regular,
                    color: COLORS.text,
                  }}
                />
                <TextInput
                  value={lastName}
                  onChangeText={setLastName}
                  accessibilityLabel="Last name"
                  placeholder="Last name"
                  placeholderTextColor={COLORS.textDim}
                  autoCapitalize="words"
                  style={{
                    flex: 1,
                    backgroundColor: COLORS.inputBg,
                  borderWidth: 1,
                  borderColor: COLORS.outline,
                    borderRadius: RADII.md,
                    paddingHorizontal: 16,
                    paddingVertical: 14,
                    fontSize: 15,
                    fontFamily: FONTS.regular,
                    color: COLORS.text,
                  }}
                />
              </View>

              <TextInput
                value={email}
                onChangeText={setEmail}
                accessibilityLabel="Email address"
                placeholder="Email address"
                placeholderTextColor={COLORS.textDim}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
                textContentType="emailAddress"
                style={{
                  backgroundColor: COLORS.inputBg,
                  borderWidth: 1,
                  borderColor: COLORS.outline,
                  borderRadius: RADII.md,
                  paddingHorizontal: 16,
                  paddingVertical: 14,
                  fontSize: 15,
                  fontFamily: FONTS.regular,
                  color: COLORS.text,
                }}
              />

              <TextInput
                value={password}
                onChangeText={setPassword}
                accessibilityLabel="Password (6+ characters)"
                placeholder="Password (6+ characters)"
                placeholderTextColor={COLORS.textDim}
                secureTextEntry
                textContentType="newPassword"
                style={{
                  backgroundColor: COLORS.inputBg,
                  borderWidth: 1,
                  borderColor: COLORS.outline,
                  borderRadius: RADII.md,
                  paddingHorizontal: 16,
                  paddingVertical: 14,
                  fontSize: 15,
                  fontFamily: FONTS.regular,
                  color: COLORS.text,
                }}
              />

              <AnimatedPressable
                onPress={handleEmailSignUp}
                disabled={isLoading}
                style={{
                  backgroundColor: COLORS.primary,
                  borderRadius: RADII.lg,
                  paddingVertical: 16,
                  alignItems: "center",
                  opacity: isLoading ? 0.6 : 1,
                  marginTop: 4,
                }}
              >
                {isLoading ? (
                  <ActivityIndicator color={COLORS.onPrimary} />
                ) : (
                  <Text
                    style={{
                      color: COLORS.onPrimary,
                      fontFamily: FONTS.bold,
                      fontSize: 16,
                    }}
                  >
                    Create Account
                  </Text>
                )}
              </AnimatedPressable>

              <Pressable
                onPress={() => {
                  setMode("options");
                  setError(null);
                }}
                accessibilityRole="button"
                style={{ alignItems: "center", justifyContent: "center", minHeight: 44 }}
              >
                <Text
                  style={{
                    fontFamily: FONTS.medium,
                    fontSize: 14,
                    color: COLORS.textDim,
                  }}
                >
                  Back to sign-in options
                </Text>
              </Pressable>
            </View>
          )}

          {/* ═══ Sign In Form ═══ */}
          {mode === "signin" && (
            <View style={{ gap: 12 }}>
              <TextInput
                value={email}
                onChangeText={setEmail}
                accessibilityLabel="Email address"
                placeholder="Email address"
                placeholderTextColor={COLORS.textDim}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
                textContentType="emailAddress"
                style={{
                  backgroundColor: COLORS.inputBg,
                  borderWidth: 1,
                  borderColor: COLORS.outline,
                  borderRadius: RADII.md,
                  paddingHorizontal: 16,
                  paddingVertical: 14,
                  fontSize: 15,
                  fontFamily: FONTS.regular,
                  color: COLORS.text,
                }}
              />

              <TextInput
                value={password}
                onChangeText={setPassword}
                accessibilityLabel="Password"
                placeholder="Password"
                placeholderTextColor={COLORS.textDim}
                secureTextEntry
                textContentType="password"
                style={{
                  backgroundColor: COLORS.inputBg,
                  borderWidth: 1,
                  borderColor: COLORS.outline,
                  borderRadius: RADII.md,
                  paddingHorizontal: 16,
                  paddingVertical: 14,
                  fontSize: 15,
                  fontFamily: FONTS.regular,
                  color: COLORS.text,
                }}
              />

              <AnimatedPressable
                onPress={handleEmailSignIn}
                disabled={isLoading}
                style={{
                  backgroundColor: COLORS.primary,
                  borderRadius: RADII.lg,
                  paddingVertical: 16,
                  alignItems: "center",
                  opacity: isLoading ? 0.6 : 1,
                  marginTop: 4,
                }}
              >
                {isLoading ? (
                  <ActivityIndicator color={COLORS.onPrimary} />
                ) : (
                  <Text
                    style={{
                      color: COLORS.onPrimary,
                      fontFamily: FONTS.bold,
                      fontSize: 16,
                    }}
                  >
                    Sign In
                  </Text>
                )}
              </AnimatedPressable>

              <Pressable
                onPress={() => {
                  setMode("options");
                  setError(null);
                }}
                accessibilityRole="button"
                style={{ alignItems: "center", justifyContent: "center", minHeight: 44 }}
              >
                <Text
                  style={{
                    fontFamily: FONTS.medium,
                    fontSize: 14,
                    color: COLORS.textDim,
                  }}
                >
                  Back to sign-in options
                </Text>
              </Pressable>
            </View>
          )}

          {/* Loading */}
          {isLoading && mode === "options" && (
            <View style={{ alignItems: "center", marginTop: 12 }}>
              <ActivityIndicator color={COLORS.primary} />
            </View>
          )}

          {/* Error */}
          {error && (
            <View
              style={{
                backgroundColor: COLORS.error + "15",
                borderColor: COLORS.error + "33",
                borderWidth: 1,
                borderRadius: RADII.md,
                padding: 12,
                marginTop: 12,
              }}
            >
              <Text
                style={{
                  color: COLORS.error,
                  fontSize: 13,
                  fontFamily: FONTS.regular,
                  textAlign: "center",
                }}
              >
                {error}
              </Text>
            </View>
          )}

          {/* Legal — tappable links (App Store requirement) */}
          <Text style={{ color: COLORS.textDim, fontSize: 11, fontFamily: FONTS.regular, textAlign: "center", marginTop: 28, lineHeight: 16, paddingHorizontal: 20 }}>
            By continuing, you agree to our Terms of Service and Privacy Policy.
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", columnGap: 24 }}>
            <Pressable
              testID="sign-in-terms"
              accessibilityRole="link"
              onPress={() => Linking.openURL(SUPPORT_BASE_URL + "/terms")}
              style={{ minHeight: 44, minWidth: 44, alignItems: "center", justifyContent: "center" }}
            >
              <Text style={{ color: COLORS.primary, fontSize: 13, fontFamily: FONTS.medium, textDecorationLine: "underline" }}>
                Terms of Service
              </Text>
            </Pressable>
            <Pressable
              testID="sign-in-privacy"
              accessibilityRole="link"
              onPress={() => Linking.openURL(SUPPORT_BASE_URL + "/privacy")}
              style={{ minHeight: 44, minWidth: 44, alignItems: "center", justifyContent: "center" }}
            >
              <Text style={{ color: COLORS.primary, fontSize: 13, fontFamily: FONTS.medium, textDecorationLine: "underline" }}>
                Privacy Policy
              </Text>
            </Pressable>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeScreen>
  );
}
