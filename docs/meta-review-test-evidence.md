# AiBA App Review test evidence

Verified on 9 November 2026 against https://aiba.zwtechnologies.in.

## Completed checks

- Original Meta test sender: +1 555-181-8851, phone number ID `1447136271818201`.
- Meta reports the sender connected on Cloud API. AiBA has working saved credentials and the app is subscribed to the messaging account.
- A real recipient sent a review-test message to this sender. The production webhook stored the message in the correct workspace and it appeared in Inbox.
- A reply was sent using the AiBA Inbox composer: “AiBA reviewer test received. This reply was sent from the AiBA inbox.” Meta reported **delivered**, with no delivery error.
- An AiBA-authorized token with `business_management` granted successfully called `GET /v27.0/me/businesses?fields=id,name` (HTTP 200). Meta's Testing page can take up to 24 hours to reflect successful calls.

The test sender demonstrates Cloud API messaging. It does not demonstrate onboarding an existing WhatsApp Business mobile app number through coexistence.

## Screencast sequence

Record only the demo workspace; hide credentials, tokens, unrelated chats, and billing details.

1. Sign in to AiBA with the reviewer/demo account.
2. Open Settings → WhatsApp and show the connected demo sender.
3. Send a fresh message from the authorized recipient's WhatsApp to the test sender.
4. Open that conversation in AiBA Inbox, show the received message, and reply from the composer.
5. Show the reply arriving on WhatsApp and its delivery status in AiBA.
6. For `whatsapp_business_management`, show the actual template-management feature, including listing templates and creating or viewing a real test template. Record a successful operation before claiming this feature is demonstrated.

For an Embedded Signup/coexistence review, additionally record a successful customer onboarding flow using an eligible WhatsApp Business mobile app number: launch connection from AiBA, grant permissions, complete Meta's mobile-app authorization, return to AiBA, and demonstrate the resulting connection. A Cloud API test-number recording cannot establish that this flow works.

## Still required before submission

- Upload the relevant screencasts and provide a working reviewer login plus exact navigation instructions.
- Confirm the requested permissions match the features demonstrated. Do not create artificial events merely to change optional API counters.
- Check app contact-email verification, privacy policy, terms, and data-deletion settings.
- Confirm required API tests have appeared in Meta's Testing page.
- Verify the final deployed app, including the Inbox connection-status correction in commit `1d0ae6d`.

App Review submission and approval are separate from successful messaging tests. Advanced Access and public customer onboarding have not been established by these tests.
