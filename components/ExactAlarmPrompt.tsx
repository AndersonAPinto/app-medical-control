import React, { useEffect, useState } from "react";
import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import ConfirmDialog from "@/components/ConfirmDialog";
import Colors from "@/constants/colors";
import { useTheme } from "@/lib/theme-context";
import { openExactAlarmSettings } from "@/lib/exact-alarm";

const ASKED_KEY = "toma.exactAlarmAsked";

/** Pede uma única vez, a quem já tem remédio, que libere o horário exato. */
export default function ExactAlarmPrompt({ hasMedications }: { hasMedications: boolean }) {
  const { isDark } = useTheme();
  const colors = isDark ? Colors.dark : Colors.light;
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    // Antes do Android 14 a permissão já vem ligada.
    if (!hasMedications || Platform.OS !== "android" || Number(Platform.Version) < 34) return;

    AsyncStorage.getItem(ASKED_KEY)
      .then((asked) => setVisible(asked === null))
      .catch(() => {});
  }, [hasMedications]);

  const close = () => {
    setVisible(false);
    AsyncStorage.setItem(ASKED_KEY, "1").catch(() => {});
  };

  return (
    <ConfirmDialog
      visible={visible}
      title="Avisar na hora certa"
      message={'Para o lembrete tocar no horário, ative "Alarmes e lembretes" para o Toma Aí na próxima tela.'}
      icon="alarm"
      iconColor={colors.tint}
      confirmColor={colors.tint}
      confirmLabel="Ativar"
      cancelLabel="Agora não"
      dismissOnBackdrop={false}
      onConfirm={() => {
        close();
        openExactAlarmSettings();
      }}
      onCancel={close}
    />
  );
}
