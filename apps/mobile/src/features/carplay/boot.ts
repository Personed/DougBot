import { NativeModules, Platform } from "react-native";

// Only in an iPhone build made with `TALOS_CARPLAY=1` (docs/adr/doug-0130-carplay-voice.md). Here, before the screens,
// because the car may open the app with no screen at all.
if (Platform.OS === "ios" && NativeModules.DougCar) require("./start").startCar();
