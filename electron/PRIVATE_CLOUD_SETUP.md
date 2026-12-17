# Maha Enterprise Private Cloud Credentials

The Electron private-cloud backup integration uses Telegram at runtime. Credentials are deliberately not stored in the source code or application database.

## Required environment variables

- `MAHA_TELEGRAM_BOT_TOKEN`: a newly rotated Telegram bot token.
- `MAHA_TELEGRAM_CHAT_ID`: the private chat ID that receives backups.

See `private-cloud.env.example` for the variable names. It is a template only; this application does not load that file automatically.

## Windows PowerShell (current terminal)

```powershell
$env:MAHA_TELEGRAM_BOT_TOKEN = "PASTE_NEW_ROTATED_TOKEN"
$env:MAHA_TELEGRAM_CHAT_ID = "PASTE_PRIVATE_CHAT_ID"
npm run electron:dev
```

## Windows PowerShell (persistent user environment)

```powershell
[Environment]::SetEnvironmentVariable("MAHA_TELEGRAM_BOT_TOKEN", "PASTE_NEW_ROTATED_TOKEN", "User")
[Environment]::SetEnvironmentVariable("MAHA_TELEGRAM_CHAT_ID", "PASTE_PRIVATE_CHAT_ID", "User")
```

Restart the terminal and Electron app after setting persistent variables.

## Important security action

A Telegram bot token was previously committed to the repository. Treat that token as compromised and revoke/rotate it with BotFather immediately. Removing it from the current source file does not erase it from Git history. Never paste the replacement token into GitHub source files, issues, pull requests, or chat logs.
