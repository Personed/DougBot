import { ApiError, useSetPortalClientLogo } from "@talos/client";
import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import { useToast } from "@/ui";
import { PHOTO_MAX_BASE64, photoContentType } from "../me/logic";
import { useOrgId } from "../shared/hooks";
import { errorHaptic, successHaptic } from "../shared/parts";
import { usePortalFailed, usePortalWords } from "./hooks";

/**
 * Changing a portal client's logo from the phone ("Trocar logo"): from the photo library with the system's square
 * crop preview, or a picture from Files (the server cuts it square, `squareLogo`), or taking it away. Every way says
 * what happened. The server keeps it (`PUT`/`DELETE …/portal/clients/{client}/logo`, who may `assign_work`).
 */
export function useClientLogo(client: string) {
  const w = usePortalWords();
  const e = w.clientEdit;
  const orgId = useOrgId();
  const toast = useToast();
  const failed = usePortalFailed();
  const setLogo = useSetPortalClientLogo(orgId, client);
  const fail = (error: unknown) => {
    errorHaptic();
    if (error instanceof ApiError && error.status === 404 && error.code === "not_found")
      toast({ title: e.notOnServer, icon: "x" });
    else failed(error);
  };
  const send = async (base64: string, contentType: ReturnType<typeof photoContentType>) => {
    if (base64.length > PHOTO_MAX_BASE64) {
      toast({ title: e.pictureTooBig, icon: "x" });
      return;
    }
    await setLogo.mutateAsync({ imageBase64: base64, contentType });
    successHaptic();
    toast({ title: e.pictureSaved, icon: "check" });
  };
  const fromLibrary = async () => {
    try {
      const picked = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.8,
        base64: true,
      });
      const asset = picked.canceled ? null : picked.assets[0];
      if (!asset?.base64) return;
      await send(asset.base64, photoContentType(asset.mimeType, asset.fileName, asset.base64));
    } catch (error) {
      fail(error);
    }
  };
  const fromFiles = async () => {
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: ["image/png", "image/jpeg", "image/webp"],
        copyToCacheDirectory: true,
        multiple: false,
      });
      const asset = res.canceled ? null : res.assets[0];
      if (!asset) return;
      const base64 = await new File(asset.uri).base64();
      await send(base64, photoContentType(asset.mimeType, asset.name, base64));
    } catch (error) {
      fail(error);
    }
  };
  const remove = () =>
    setLogo.mutate(null, {
      onSuccess: () => toast({ title: e.pictureRemoved, icon: "check" }),
      onError: fail,
    });
  return { fromLibrary, fromFiles, remove, busy: setLogo.isPending };
}
