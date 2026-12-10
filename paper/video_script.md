# FewKey demo video: 3-minute script

**Recording.** Use the Windows Snipping Tool: press **Win + Shift + R**, drag across the whole screen, press
**Start**, and switch the microphone on in its toolbar. Alternatively, use Xbox Game Bar (**Win + Alt + R** records the
Brave window). Don't use OBS with a webcam source: Windows lets only one program use the camera at a time, so FewKey
would lose it.

**Before you start:** both servers running, Brave at http://localhost:5173, the window maximised, notifications off,
and a quiet room. Do one rehearsal without recording. It's fine to record in 3–4 short clips and join them in
Clipchamp (built into Windows): drag the clips in, then Export → 1080p.

| Time | Show on screen | Say (about 420 words) |
|---|---|---|
| 0:00–0:20 | The FewKey home page | "This is FewKey, my CSE 518 project. Webcam head and eye tracking is free, but it misses by two to five degrees, so normal on-screen keyboards are painful to use hands-free. FewKey makes the keys few and big, and lets a language model work out the word." |
| 0:20–0:50 | **Channel check → Head.** Click Calibrate and follow the 9 dots by turning your head, then run Validate and show the result card | "The pointer comes from my head, tracked by Google's MediaPipe in the browser. I calibrate by pointing my nose at nine dots, and the app fits a mapping from head angle to the screen. Validation measures the error: here it's about one and a half degrees, well within the key size." |
| 0:50–1:50 | **Free typing**: Channel *Head*, Keys *3*, Decoder *LLM*. Type **"it is very windy today"**. After each word, pause so the candidate list is visible, then Accept | "This is the hardest layout: only three keys, a–g, h–o and p–z. I select a key by holding the cursor on it for 0.8 seconds; the ring shows the dwell. Each key holds a group of letters, so 'is' and other words share a key code. The decoder lists every dictionary word that fits. The language model, SmolLM2 running locally on my GPU in about 36 milliseconds, ranks them using the sentence so far, so 'windy' comes first after 'very'. If it's wrong, I dwell on Next to see the next candidate, and Accept commits the word." |
| 1:50–2:15 | Change the decoder to **n-gram** and type **"is very"** again, showing that the top candidate is wrong (for example "times" instead of "windy") | "For comparison, here is the classic n-gram decoder, like predictive text on old phones. With three keys it gets many words wrong: in my offline test over 478 standard phrases it ranked the right word first 73 percent of the time, against 88 percent for the language model." |
| 2:15–2:40 | Switch to **5 keys** or **8 keys** and type a word quickly | "With five or eight keys there is less ambiguity, but the keys are smaller and harder to hit. In my own pilot, typing 24 phrases with my head, three keys were actually my fastest layout, at about 7.4 words per minute, with no errors left in the text. Eye gaze through the webcam is built too, but it is not yet reliable enough for typing, so that is my next step." |
| 2:40–3:00 | **Run study** setup page, then the GitHub page (github.com/Kelin-patel/fewkey) | "FewKey includes the complete study harness, with counterbalancing, calibration, logging and NASA-TLX, plus the analysis code. I tested the full pipeline myself as a pilot, so it is a feasibility check, not a user study. The 12-person study is the next step. The code is on GitHub. Thanks for watching!" |

**Tips**
- If a word comes out wrong, keep going: it shows the Next button doing its job.
- Leave gaze out of the video: the submission covers head pointing.
- Speak a little slower than feels natural; three minutes is about 420 words.
- Export at 1080p. If the upload page has a size limit, export at 720p.
