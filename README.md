# Next Clip

Local video recommendation demo. HTML page banati hai, CSS design sambhalti hai, aur JavaScript video player aur recommendations chalati hai.

## Chalao

PowerShell mein project folder se:

```powershell
node server.cjs
```

Personalized Home ke liye `sqlite3` command PATH par honi chahiye. Browser mein [Next Clip](http://127.0.0.1:3000) kholo. Home ka **All** poora catalog dikhata hai aur recent watches ki recommendations pehle rakhta hai. Naye profile mein music pehle dikhta hai. Video select karo to player aur sidebar khulte hain. **Autoplay next** se agle video ka automatic playback control karo. **Add videos** se apni MP4 ya WebM clips add kar sakte ho. Uploads aur unke tags browser ke IndexedDB mein save hote hain.

## Render par deploy karo

GitHub repository ko Render ke **New Web Service** se connect karo. Language **Docker** select karo aur repository root ka `Dockerfile` use karo. Docker image `sqlite3` install karti hai aur server Render ke `PORT` par chalta hai. HTTP health check path `/` rakho.

Deploy ke baad apna public URL laga kar PowerShell mein API check karo.

```powershell
$api = 'https://YOUR-SERVICE.onrender.com'
Invoke-RestMethod "$api/api/home" -Headers @{'x-next-clip-profile' = 'demo-user'}
```

Naye profile ke liye khaali `ids` expected hain. Render Free par local SQLite watch history restart, redeploy ya spin-down par reset ho sakti hai. `/api/home` built-in sample catalog se IDs deta hai. Demo profile header authentication provide nahi karta, isliye private user data bhejne se pehle API authentication add karo.

## For you kaise banti hai

Server `watch-history.sqlite` mein browser profile, video ID, topic, played seconds, duration aur last watch time save karta hai. Ek hi video ko ek din mein dobara chalane par us din ka sab se zyada watched fraction count hota hai. Pichhle saat din use hote hain, aur har guzre hue din ka weight aadha ho jata hai. Agar recent weight ka 70% Cricket aur 30% AI ho, feed available videos mein se isi ratio ke qareeb aati hai. Ek topic ki maximum target share 80% hai. Baqi jagah doosre topics ke liye hai.

Player sidebar mein **For you** personalized mix dikhata hai. **All** isi mix ko pehle rakhta hai, phir related aur baqi videos dikhata hai. **From [channel]** aur topic chips current video ke hisaab se badalte hain. **Recently uploaded** known upload dates ke hisaab se newest first dikhata hai. **Related** aur autoplay current video se milti videos use karte hain.

## Match kaise banta hai

File name se starting tags bante hain. **Save tags** se unko edit kar sakte ho. Agar ek clip ke tags `football, goals, messi, highlights, barcelona` hain aur doosri ke `football, goals, messi, highlights` hain, to 4 shared tags / 5 total distinct tags = **80% match**.

Topic wali videos ki recommendations aur autoplay usi topic mein rehti hain. Tags similar videos ko upar rakhne mein madad karte hain. Match percentage interface mein show nahi hoti. Topic ke baghair uploaded clips ke liye shared tags use hote hain.

Library mein local samples aur YouTube videos ka catalog hai. Topic ya search se videos find karo. YouTube videos internet se player mein stream hoti hain. Catalog mein Yaqeen Institute, NoCopyrightSounds, Kurzgesagt aur BBC Earth ke public channel feeds ki saved entries bhi hain. Agar kisi video ka embed unavailable ho to **Watch on YouTube** se source khol sakte ho.

**Recommended videos** watch history aur feedback se bhi rank hoti hain. Zyada dekhi gayi aur liked videos se milte topics ko boost milta hai. Dislike aur Not interested se video recommendations se hat jati hai aur similar topics ka score kam hota hai. Not interested wali video library se khol kar **Show in recommendations** dabao to feedback undo ho jata hai. Watch history aur feedback isi browser mein save hote hain.

Recommendation ka code `dist/recommend.mjs` mein hai. Player aur library ka code `dist/app.mjs` mein hai.

## Sample video credits

- Waterfall in Ireland, Maoileann. [Source and license](https://commons.wikimedia.org/wiki/File:Waterfall-1013185,_Dingle_Peninsula,_Co._Kerry,_Ireland.webm)
- Botanical Garden Waterfall, Speedrunz, CC BY 4.0. [Source](https://commons.wikimedia.org/wiki/File:Waterfall_in_Xiamen_Botanical_Garden.webm) · [License](https://creativecommons.org/licenses/by/4.0/)
- Flower Close-up. [MDN CC0 sample video](https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.webm)
