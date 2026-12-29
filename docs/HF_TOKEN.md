# Hugging Face token: how to get it and how the app uses it

A token is **optional**. You need one when a download answers "Hugging Face asks for a login" (a *gated* model), and it also avoids download rate limits. **SAM 3 is gated** (`facebook/sam3`): without a token it cannot download its checkpoints. The other optional models are public, so they download without one.

## Get a token

1. Create a free account at <https://huggingface.co/join> and confirm your email.
2. Open <https://huggingface.co/settings/tokens> and press **Create new token**.
3. Choose the type **Read** (a fine-grained token also works if it has read access to the repositories you need). Name it, for example, "Corridorkey2.0 studio-GUI".
4. Copy the token. It starts with `hf_` and Hugging Face shows it **only once**.
5. For a gated model, open that model's page (the **Model page** link under each model on the Models page) while signed in to the same account and press **Agree and access repository**. Access is sometimes instant and sometimes needs the publisher's approval.

## Give it to the app

* **Models page → Hugging Face access:** paste the token and press **Save and check**. The app asks Hugging Face who the token belongs to and shows the result. A token Hugging Face refuses is not kept. If Hugging Face cannot be reached, the token is saved and the page says it could not be checked.
* Or start the app with the environment variable `HF_TOKEN` (or `HUGGING_FACE_HUB_TOKEN`) set. A saved token takes precedence.
* Then press **Download** (or **Try again**) on the model.

## What the app does with it

* Stored in one file, `hf-token`, in the app's data folder, readable by your user account only (mode 600 on Linux and macOS).
* Sent **only** to the Hugging Face address the app is set to (Setup → Hugging Face address). It is never sent to another host, even when a file redirects to a download server.
* **Never** returned to the browser (the page gets only the first and last characters) and never written to the log. It is passed as `HF_TOKEN` to **one** thing only: the SAM 3 step, because the `sam3` package downloads its gated checkpoints itself. Renders, passes and the other click-to-select methods do not get it.
* Removing it (**Remove** on the same card) deletes the file. You can also revoke the token on the Hugging Face settings page. A token set with `HF_TOKEN` can only be removed by unsetting the variable.
* Changing it is only possible from the computer that runs the server, not from another machine on the network.

## If a download still fails

| Message | What it means | What to do |
|---|---|---|
| "asks for a login (HTTP 401)" | the model is gated and no token is set | follow the steps above |
| "refused the request even with your token (HTTP 403)" | the token works but this account has no access to the model yet, or the token lacks read access | accept the licence on the model page with the same account; create a Read token |
| "did not accept this token" when saving | mistyped, expired or revoked | create a new token |
