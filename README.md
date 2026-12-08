# ZIP Code Address Finder

Real US street addresses + phone numbers from a ZIP code, side by side with a map.

## How it works
- Enter a 5-digit ZIP code (city optional) and tap **Search Maps**
- Server looks up the ZIP with Zippopotam (city/state) and OpenStreetMap Nominatim (real public places/businesses in that ZIP)
- Map on the left with numbered pins, address + phone cards on the right
- Phone-bearing places come first. Each card has **Copy address**, **Copy phone**, and **Copy address + phone**
- Addresses are real public places, not private home addresses. A phone shows only where public data has one.

## Run locally
```
npm start
# open http://localhost:3000
```

## Deploy on Render
1. Push this repo to GitHub
2. Render dashboard → New → Web Service → pick this repo
3. Build Command: `npm install`
4. Start Command: `npm start`
5. Plan: Free. No environment variables / API keys needed.

Or use the `render.yaml` in this repo (Blueprint deploy).
