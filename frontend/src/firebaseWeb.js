import { initializeApp, getApps } from "firebase/app";
import { Capacitor } from "@capacitor/core";
if (!Capacitor.isNativePlatform() && !getApps().length) initializeApp({"appId":"1:263377453474:android:3347c646cb98243b7332fb","authDomain":"vaanisetu-e395b.firebaseapp.com","apiKey":"AIzaSyD5TCVzQ_MXSf9M78eeZWS32JoQL3jvvWs","projectId":"vaanisetu-e395b"});