import { initializeApp, getApps } from "firebase/app";
import { Capacitor } from "@capacitor/core";
if (!Capacitor.isNativePlatform() && !getApps().length) initializeApp({"appId":"1:263377453474:web:55006301d846efe87332fb","authDomain":"vaanisetu-e395b.firebaseapp.com","apiKey":"AIzaSyD8_BoFWi6UdINgRBWk3vXRRZROgjBbZvE","projectId":"vaanisetu-e395b"});