APC Companion 1.0.1
===================

APC Companion connects the Auction Price Capture addon to the shared APC price cloud, so you get
the newest prices other players found and share your own, even when nobody else is online.

Install
  1. Unzip this folder anywhere you like, for example in Documents.
  2. Start "APC Companion.exe". The APC icon appears in the notification area (next to the clock)
     and the APC Companion window opens. It finds World of Warcraft by itself.
  3. In game, type /reload once to load the newest prices.

While it runs
  - The APC icon is always in the notification area. Right-click it to open the window or quit.
  - Closing the window keeps sharing in the background; "Quit" stops it.
  - "Start with Windows" is off unless you turn it on in the window. You can also turn it off in
    Task Manager > Startup apps.

Updates
  When a new version is out, the window shows "APC Companion x.y.z is available" with an
  "Install update" button. One click downloads it from the project's GitHub releases, checks its
  SHA-256 fingerprint, swaps the files and restarts the companion. Your settings stay. If anything
  goes wrong, the current version keeps running. Nothing is installed without your click.

What is shared
  Item, market (region, realm, faction), price, quantity and when it was seen.
  Never your account, character or guild names. Your PC is identified only by a random key.

What it changes on your PC
  - Reads  WTF\Account\<account>\SavedVariables\AuctionPriceCapture.lua (read only)
  - Writes Interface\AddOns\AuctionPriceCapture\NetworkPrices.lua (the prices the addon loads)
  - Keeps its settings in %APPDATA%\APC Companion (updates are downloaded to its "update" folder
    and removed after installing)
  - When you install an update: replaces the files in this folder

Uninstall
  Quit it from the tray icon, then delete this folder and %APPDATA%\APC Companion.

Files
  APC Companion.exe   the program (tray icon and window)
  engine\node.exe     Node.js, the runtime that does the syncing
  app\                the sync code (plain JavaScript, readable by anyone)
