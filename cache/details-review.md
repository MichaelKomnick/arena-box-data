The daily catalog build checks every card's details against its picture. These cards need a person: a detail the data leaves out (filled from the picture where it could be read), or the picture and the data disagreeing (the data is kept). The readings come from comparing pictures and are usually right, but not always.

To settle a card, look at its picture and add a line to [fixes/details.txt](https://github.com/MichaelKomnick/arena-box-data/edit/main/fixes/details.txt) for each detail listed: the card number, the detail and its value, for example `HTR-1-014 energy 0`. A line with the value the data or the picture already has confirms it. If the card really has none, use `none`, like `BLC-1-081 generated none`. The card leaves this list on the next build, and this issue closes when the list is empty.

Details: `type` (Character, Event or Site), `energy` (cost, in the frame), `ap` (ACTION N), `bp` (like 3000, 3000+ or 3000-), `generated` (energy letters for the circles at the bottom right, with + for the ⊕, like PP or U+: P Purple, R Red, U Blue, G Green, Y Yellow), `activation` (its color, like Blue), `trigger` (its trigger text, or none).

**4 cards:**

| Card | Name | Type | What to check | Picture |
| --- | --- | --- | --- | --- |
| BLC-2-016 | Ichigo Kurosaki (016) (Box Topper Foil) | Character | **energy**: the data says 0, the picture of Ichigo Kurosaki (Winner) [UEPR] shows 6 (kept the data) | [picture](https://tcgplayer-cdn.tcgplayer.com/product/629794_in_1000x1000.jpg) |
| BLC-4-065 | Nanao Ise (065) | Character | **generated**: the data says 2 circles, the picture of Nanao Ise (065) (R*) [UEX08BT] shows 3 circles (kept the data) | [picture](https://tcgplayer-cdn.tcgplayer.com/product/727847_in_1000x1000.jpg) |
| JJK-3-037 | Suguru Geto (037) | Character | **energy**: the data says 0, the picture of Suguru Geto (Winner) [UEPR] shows 6 (kept the data) | [picture](https://tcgplayer-cdn.tcgplayer.com/product/637758_in_1000x1000.jpg) |
| YYH-1-025 | Younger Toguro (025) | Character | **energy**: the data says 8, the picture of Younger Toguro (025) (SR**) [UE13BT] shows 6 (kept the data) | [picture](https://tcgplayer-cdn.tcgplayer.com/product/658778_in_1000x1000.jpg) |
