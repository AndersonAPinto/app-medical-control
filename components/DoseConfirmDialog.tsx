import React, { useEffect, useState } from "react";
import { View, Text, StyleSheet, Pressable, Platform } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import DateTimePicker, { type DateTimePickerEvent } from "@react-native-community/datetimepicker";
import * as Haptics from "expo-haptics";
import ConfirmDialog from "@/components/ConfirmDialog";
import Colors from "@/constants/colors";
import { useTheme } from "@/lib/theme-context";
import { nextDoseAt, timeOnDay, validateTakenAt, type TakenAtError } from "@shared/dose-time";

const STEP_MINUTES = 15;

const ERROR_TEXT: Record<TakenAtError, string> = {
  FUTURE: "Esse horário ainda não chegou.",
  TOO_OLD: "Só é possível registrar doses das últimas 48 horas.",
  BEFORE_LAST_DOSE: "Esse horário é anterior à última dose registrada.",
};

export interface DoseConfirmMed {
  id: string;
  name: string;
  dosage: string;
  currentStock: number;
  intervalInHours: number;
  lastDoseAt?: number | null;
}

interface DoseConfirmDialogProps {
  med: DoseConfirmMed | null;
  loading?: boolean;
  /** Motivo da recusa do último registro. */
  errorMessage?: string | null;
  /** `takenAt` é null quando a dose foi tomada agora. */
  onConfirm: (takenAt: number | null) => void;
  onCancel: () => void;
}

function formatClock(millis: number): string {
  return new Date(millis).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

function dayWord(millis: number, now: number): string {
  const day = new Date(millis).toDateString();
  if (day === new Date(now).toDateString()) return "hoje";
  if (day === new Date(timeOnDay(-1, 0, now)).toDateString()) return "ontem";
  if (day === new Date(timeOnDay(1, 0, now)).toDateString()) return "amanhã";
  return new Date(millis).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
}

export default function DoseConfirmDialog({ med, loading = false, errorMessage, onConfirm, onCancel }: DoseConfirmDialogProps) {
  const { isDark } = useTheme();
  const colors = isDark ? Colors.dark : Colors.light;
  const [adjusting, setAdjusting] = useState(false);
  const [dayOffset, setDayOffset] = useState<0 | -1>(0);
  const [minutes, setMinutes] = useState(0);
  const [showPicker, setShowPicker] = useState(false);

  // Cada remédio abre em "Agora", sem herdar o ajuste do anterior.
  useEffect(() => {
    setAdjusting(false);
    setShowPicker(false);
  }, [med?.id]);

  const now = Date.now();
  const takenAt = adjusting ? timeOnDay(dayOffset, minutes, now) : now;
  const error = adjusting && med ? validateTakenAt(takenAt, now, med.lastDoseAt ?? null) : null;

  // Não bloqueia: a pessoa pode mesmo ter tomado antes da hora.
  const tooClose =
    adjusting && !!med?.lastDoseAt && takenAt < nextDoseAt(med.lastDoseAt, med.intervalInHours) - 5 * 60 * 1000;

  const startAdjusting = () => {
    const current = new Date();
    setDayOffset(0);
    setMinutes(Math.floor((current.getHours() * 60 + current.getMinutes()) / STEP_MINUTES) * STEP_MINUTES);
    setAdjusting(true);
  };

  // Passar da meia-noite muda o dia junto com a hora.
  const step = (delta: number) => {
    Haptics.selectionAsync();
    const next = minutes + delta;
    if (next < 0) {
      if (dayOffset === -1) return;
      setDayOffset(-1);
    } else if (next >= 1440) {
      if (dayOffset === 0) return;
      setDayOffset(0);
    }
    setMinutes((next + 1440) % 1440);
  };

  const handlePicked = (event: DateTimePickerEvent, date?: Date) => {
    // No Android o seletor é um diálogo que fecha sozinho; no iOS fica aberto até tocar de novo.
    if (Platform.OS === "android") setShowPicker(false);
    if (event.type === "set" && date) setMinutes(date.getHours() * 60 + date.getMinutes());
  };

  const renderOption = (label: string, selected: boolean, onPress: () => void) => (
    <Pressable
      style={[styles.segmentItem, selected && { backgroundColor: colors.surface }]}
      onPress={() => {
        Haptics.selectionAsync();
        onPress();
      }}
      disabled={loading}
      accessibilityRole="button"
      accessibilityState={{ selected }}
    >
      <Text style={[styles.segmentText, { color: selected ? colors.text : colors.textSecondary }]}>{label}</Text>
    </Pressable>
  );

  const renderStep = (icon: "remove" | "add", delta: number, label: string) => (
    <Pressable
      style={({ pressed }) => [styles.stepBtn, { borderColor: colors.border, backgroundColor: colors.inputBg }, pressed && { opacity: 0.7 }]}
      onPress={() => step(delta)}
      disabled={loading}
      accessibilityLabel={label}
    >
      <Ionicons name={icon} size={20} color={colors.text} />
    </Pressable>
  );

  return (
    <ConfirmDialog
      visible={!!med}
      title="Confirmar Dose"
      message={med ? `Registrar dose de ${med.name} (${med.dosage})?\n\nEstoque atual: ${med.currentStock} un.` : ""}
      icon="medical"
      iconColor={colors.success}
      confirmLabel="Tomei"
      cancelLabel="Cancelar"
      confirmColor={colors.success}
      loading={loading}
      confirmDisabled={!!error}
      onConfirm={() => onConfirm(adjusting ? Math.min(takenAt, Date.now()) : null)}
      onCancel={onCancel}
    >
      <View style={styles.content}>
        <View style={[styles.segment, { backgroundColor: colors.inputBg }]}>
          {renderOption("Tomei agora", !adjusting, () => {
            setAdjusting(false);
            setShowPicker(false);
          })}
          {renderOption("Ajustar horário", adjusting, () => {
            if (!adjusting) startAdjusting();
          })}
        </View>

        {adjusting && (
          <>
            <View style={styles.timeRow}>
              {renderStep("remove", -STEP_MINUTES, "15 minutos a menos")}
              <Pressable
                style={[styles.timeBox, { backgroundColor: colors.tintLight, borderColor: colors.tint }]}
                onPress={() => setShowPicker((prev) => !prev)}
                disabled={loading || Platform.OS === "web"}
                accessibilityRole="button"
                accessibilityLabel="Escolher o horário em que tomou a dose"
              >
                <Text style={[styles.timeText, { color: colors.tint }]}>{formatClock(takenAt)}</Text>
              </Pressable>
              {renderStep("add", STEP_MINUTES, "15 minutos a mais")}
            </View>

            <View style={[styles.segment, { backgroundColor: colors.inputBg }]}>
              {renderOption("Hoje", dayOffset === 0, () => setDayOffset(0))}
              {renderOption("Ontem", dayOffset === -1, () => setDayOffset(-1))}
            </View>

            {showPicker && Platform.OS !== "web" && (
              <DateTimePicker
                value={new Date(takenAt)}
                mode="time"
                is24Hour
                display={Platform.OS === "ios" ? "spinner" : "default"}
                onChange={handlePicked}
                themeVariant={isDark ? "dark" : "light"}
              />
            )}
          </>
        )}

        {med && (
          <Text style={[styles.hint, { color: error ? colors.warning : colors.textSecondary }]}>
            {error
              ? ERROR_TEXT[error]
              : `Próxima dose: ${formatClock(nextDoseAt(takenAt, med.intervalInHours))} ${dayWord(nextDoseAt(takenAt, med.intervalInHours), now)}`}
          </Text>
        )}

        {med && !error && tooClose && (
          <Text style={[styles.hint, { color: colors.warning }]}>
            {`Menos de ${med.intervalInHours}h depois da dose anterior (${formatClock(med.lastDoseAt!)} ${dayWord(med.lastDoseAt!, now)}). Confira o horário.`}
          </Text>
        )}

        {!!errorMessage && <Text style={[styles.hint, { color: colors.danger }]}>{errorMessage}</Text>}
      </View>
    </ConfirmDialog>
  );
}

const styles = StyleSheet.create({
  content: { gap: 12, marginTop: -8, marginBottom: 20 },
  segment: { flexDirection: "row", borderRadius: 12, padding: 4, gap: 4 },
  segmentItem: { flex: 1, minHeight: 36, borderRadius: 9, justifyContent: "center", alignItems: "center", paddingHorizontal: 8 },
  // Sem "stretch" o Android mede o texto mais estreito do que desenha em alguns
  // aparelhos (fonte do sistema trocada) e corta o fim: "Hoj", "10:1".
  segmentText: { alignSelf: "stretch", fontSize: 13, fontWeight: "600" as const, textAlign: "center" },
  timeRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  stepBtn: { width: 46, height: 46, borderRadius: 12, borderWidth: 1, justifyContent: "center", alignItems: "center" },
  timeBox: { flex: 1, minHeight: 52, borderRadius: 12, borderWidth: 1, justifyContent: "center", alignItems: "center" },
  timeText: { alignSelf: "stretch", fontSize: 22, fontWeight: "700" as const, textAlign: "center" },
  hint: { fontSize: 13, textAlign: "center" },
});
