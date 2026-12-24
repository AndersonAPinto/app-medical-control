import React, { useState } from "react";
import {
  View,
  Text,
  TextInput,
  Pressable,
  StyleSheet,
  ActivityIndicator,
  ScrollView,
  Platform,
  KeyboardAvoidingView,
} from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import Colors from "@/constants/colors";
import { useAuth } from "@/lib/auth-context";
import { useTheme } from "@/lib/theme-context";
import { apiRequest } from "@/lib/query-client";
import ConfirmDialog from "@/components/ConfirmDialog";

export default function VerifyEmailScreen() {
  const { user, refreshUser } = useAuth();
  const { isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const colors = isDark ? Colors.dark : Colors.light;
  // `email` vem preenchido na troca de endereço; sem ele, confirma o e-mail atual.
  const params = useLocalSearchParams<{ email?: string; sent?: string }>();
  const email = params.email || user?.email || "";

  const [sent, setSent] = useState(params.sent === "1");
  const [code, setCode] = useState("");
  const [sending, setSending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [dialog, setDialog] = useState<{ title: string; message: string; success?: boolean } | null>(null);

  const handleSend = async () => {
    setSending(true);
    try {
      await apiRequest("POST", "/api/auth/email/code", params.email ? { email: params.email } : {});
      setSent(true);
      setDialog({ title: "Código enviado", message: `Verifique a caixa de entrada de ${email}.`, success: true });
    } catch (e: any) {
      setDialog({ title: "Não foi possível enviar", message: e.message || "Tente novamente em alguns minutos." });
    } finally {
      setSending(false);
    }
  };

  const handleConfirm = async () => {
    if (code.length !== 6) {
      setDialog({ title: "Código incompleto", message: "Digite os 6 dígitos recebidos por e-mail." });
      return;
    }
    setConfirming(true);
    try {
      await apiRequest("POST", "/api/auth/email/verify", { code });
      await refreshUser();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      router.back();
    } catch (e: any) {
      setDialog({ title: "Não foi possível confirmar", message: e.message || "Código inválido ou expirado." });
    } finally {
      setConfirming(false);
    }
  };

  const busy = sending || confirming;

  return (
    <KeyboardAvoidingView
      style={[styles.container, { backgroundColor: colors.background }]}
      behavior={Platform.OS === "ios" ? "padding" : "height"}
      keyboardVerticalOffset={90}
    >
      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + (Platform.OS === "web" ? 34 : 0) + 24 }]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.iconHeader}>
          <View style={[styles.bigIcon, { backgroundColor: colors.tintLight }]}>
            <Ionicons name="mail-open-outline" size={36} color={colors.tint} />
          </View>
          <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
            {sent ? "Digite o código de 6 dígitos enviado para" : "Vamos enviar um código de 6 dígitos para"}
          </Text>
          <Text style={[styles.email, { color: colors.text }]}>{email}</Text>
        </View>

        {sent && (
          <>
            <Text style={[styles.label, { color: colors.text }]}>Código</Text>
            <View style={[styles.inputWrapper, { backgroundColor: colors.surface, borderColor: colors.border }]}>
              <Ionicons name="keypad-outline" size={18} color={colors.textSecondary} style={styles.inputIcon} />
              <TextInput
                style={[styles.input, { color: colors.text }]}
                value={code}
                onChangeText={(value) => setCode(value.replace(/\D/g, ""))}
                placeholder="000000"
                placeholderTextColor={colors.textSecondary}
                keyboardType="number-pad"
                autoComplete="one-time-code"
                maxLength={6}
              />
            </View>
          </>
        )}

        <Pressable
          style={({ pressed }) => [
            styles.primaryBtn,
            { backgroundColor: colors.tint },
            pressed && styles.btnPressed,
            busy && styles.btnDisabled,
          ]}
          onPress={sent ? handleConfirm : handleSend}
          disabled={busy}
        >
          {busy ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <>
              <Ionicons name={sent ? "checkmark" : "send"} size={20} color="#fff" />
              <Text style={styles.primaryBtnText}>{sent ? "Confirmar e-mail" : "Enviar código"}</Text>
            </>
          )}
        </Pressable>

        <Pressable style={styles.link} onPress={sent ? handleSend : () => setSent(true)} disabled={busy}>
          <Text style={[styles.linkText, { color: colors.tint }]}>
            {sent ? "Reenviar código" : "Já tenho um código"}
          </Text>
        </Pressable>
      </ScrollView>

      <ConfirmDialog
        visible={!!dialog}
        title={dialog?.title || ""}
        message={dialog?.message || ""}
        icon={dialog?.success ? "checkmark-circle" : "alert-circle"}
        iconColor={dialog?.success ? colors.success : colors.danger}
        confirmLabel="OK"
        confirmColor={dialog?.success ? colors.tint : colors.danger}
        singleAction
        onConfirm={() => setDialog(null)}
        onCancel={() => setDialog(null)}
      />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 20 },
  iconHeader: { alignItems: "center", marginBottom: 12 },
  bigIcon: {
    width: 72,
    height: 72,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 12,
  },
  subtitle: { fontSize: 14, fontFamily: "Inter_400Regular", textAlign: "center" },
  email: { fontSize: 15, fontFamily: "Inter_600SemiBold", textAlign: "center", marginTop: 4 },
  label: { fontSize: 13, fontFamily: "Inter_600SemiBold", marginBottom: 6, marginTop: 12 },
  inputWrapper: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 14,
    paddingHorizontal: 14,
    height: 52,
    borderWidth: 1,
  },
  inputIcon: { marginRight: 10 },
  input: { flex: 1, fontSize: 18, letterSpacing: 6, fontFamily: "Inter_600SemiBold" },
  primaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 14,
    height: 52,
    marginTop: 24,
    gap: 8,
  },
  btnPressed: { opacity: 0.85, transform: [{ scale: 0.98 }] },
  btnDisabled: { opacity: 0.6 },
  primaryBtnText: { fontSize: 16, fontFamily: "Inter_600SemiBold", color: "#fff" },
  link: { marginTop: 16, padding: 8, alignItems: "center" },
  linkText: { fontSize: 14, fontFamily: "Inter_500Medium" },
});
