import {
  GoogleSignin,
  isErrorWithCode,
  statusCodes,
} from "@react-native-google-signin/google-signin";

GoogleSignin.configure({
  webClientId: process.env.EXPO_PUBLIC_GOOGLE_CLIENT_ID,
  offlineAccess: true,
});

function toGoogleSignInError(error: unknown): Error {
  const code = isErrorWithCode(error) ? String(error.code) : "desconhecido";

  if (code === statusCodes.PLAY_SERVICES_NOT_AVAILABLE) {
    return new Error("Atualize o Google Play Services para entrar com Google.");
  }
  // Código 10 (DEVELOPER_ERROR): SHA-1 ou pacote não cadastrados no Google Cloud.
  return new Error(`Não foi possível entrar com Google (código ${code}).`);
}

/** Retorna o idToken, ou null quando o usuário cancela. Lança erro nas demais falhas. */
export async function signInWithGoogle(): Promise<string | null> {
  try {
    await GoogleSignin.hasPlayServices();
    try {
      await GoogleSignin.signOut();
    } catch {}
    const response = await GoogleSignin.signIn();
    if (response.type === "cancelled") return null;
    if (!response.data.idToken) {
      throw new Error("O Google não devolveu as credenciais.");
    }
    return response.data.idToken;
  } catch (error) {
    if (
      isErrorWithCode(error) &&
      (error.code === statusCodes.SIGN_IN_CANCELLED ||
        error.code === statusCodes.IN_PROGRESS)
    ) {
      return null;
    }
    console.error("Erro ao fazer sign in com Google:", error);
    throw isErrorWithCode(error) ? toGoogleSignInError(error) : error;
  }
}

export async function signOutGoogle(): Promise<void> {
  try {
    await GoogleSignin.signOut();
  } catch (error) {
    console.error("Erro ao fazer sign out:", error);
  }
}
