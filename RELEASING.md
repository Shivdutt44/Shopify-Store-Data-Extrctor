# नया वर्जन कैसे निकालें

## हर बार

1. `manifest.json` में `version` बढ़ाएँ (जैसे `1.1` से `1.2`) और `main` पर पुश करें।
2. GitHub पर **Actions → CI** हरा (✓) होने दें।
3. **Actions → Release → Run workflow** दबाएँ।

इसके बाद GitHub अपने-आप टेस्ट चलाता है, ZIP के साथ रिलीज़ बनाता है और वही ZIP Chrome Web Store पर
रिव्यू के लिए भेजता है। एक भी टेस्ट फेल हो, तो कुछ रिलीज़ नहीं होता।

## Chrome Web Store जोड़ना (सिर्फ़ एक बार)

इसके बिना भी Release चलता है, बस ZIP स्टोर पर खुद अपलोड करनी होगी।

1. एक्सटेंशन का **पहला वर्जन** [Developer Dashboard](https://chrome.google.com/webstore/devconsole) से हाथ से
   डालें और Store listing व Privacy भरें। Google का API नया एक्सटेंशन नहीं बना सकता।
2. [Google Cloud Console](https://console.cloud.google.com/) में प्रोजेक्ट बनाएँ और **Chrome Web Store API** चालू करें।
3. वहीं **IAM & Admin → Service Accounts** में एक service account बनाएँ (कोई रोल देने की ज़रूरत नहीं), फिर
   **Keys → Add key → JSON** से उसकी फ़ाइल डाउनलोड करें।
4. Developer Dashboard के **Account** पेज पर उस service account का ईमेल जोड़ें।
5. GitHub पर **Settings → Environments** में `chrome-web-store` नाम का environment बनाएँ और उसमें डालें:

   | किस्म | नाम | क्या डालें |
   |---|---|---|
   | Secret | `CWS_SERVICE_ACCOUNT` | JSON फ़ाइल का पूरा टेक्स्ट |

6. **Settings → Secrets and variables → Actions → Variables** में डालें:

   | किस्म | नाम | क्या डालें |
   |---|---|---|
   | Variable | `CWS_PUBLISHER_ID` | Dashboard के Publisher → Settings में लिखी ID |
   | Variable | `CWS_EXTENSION_ID` | एक्सटेंशन की 32 अक्षर की ID |

JSON फ़ाइल पासवर्ड जैसी है। उसे प्रोजेक्ट फ़ोल्डर में न रखें और किसी को न भेजें।

## अपने कंप्यूटर पर टेस्ट चलाना

```
npm install
npx playwright install chromium
python build.py
npm test
```
