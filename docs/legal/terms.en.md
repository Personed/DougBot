# Terms of Use

> [!warning] Draft, subject to legal review
> This document is a draft and must be reviewed by a lawyer before it is used with customers. Fields between brackets, `[to be filled]`, are company details that have not been provided yet.

Last updated on December 3, 2026.

## 1. Who we are and what this document is

These Terms of Use (the "Terms") are an agreement between {{legalName}}, CNPJ {{cnpj}}, with its seat at {{address}} (the "Provider", "we"), and the person or entity that uses TALOS ("you"). The person or entity that creates a workspace, or on whose behalf it is created, is the "Customer" of that workspace.

TALOS is a workspace where people and AI agents work together. The Provider operates it as a hosted service: many workspaces run on the same servers, and each workspace's data is kept separate from the others' (the "Service"). The Service is available on the web, in the Mac, Windows and Linux apps, in the iPhone and Android apps, and in a browser extension.

By creating an account, joining a workspace or using the Service in any of those ways, you accept these Terms and the Privacy Policy. If you use the Service on behalf of a company, you represent that you have authority to bind it.

The Service is for people at least 18 years old and able to enter into a contract. If you are younger, do not use it.

## 2. The Service

The Service includes channels, conversations and direct messages, agents with their own role, instructions, memory, budget and permissions, and also tasks, wiki, Drive, calendar, routines, approvals, connectors to other services, and the option to connect computers on which agents work.

The Service is in beta and evolving: features may change, be limited or be removed, and it may have faults or be interrupted. Where practicable, we tell you before removing something you rely on.

## 3. How the Service is run

The Service is multi-tenant. Every workspace has its own identifier, and the Service ties each record to the workspace it belongs to, so that people in one workspace do not see another's content. The Provider operates, monitors, updates and backs up the Service, and updates reach every workspace together.

The Customer decides who joins the workspace, with which roles, which agents exist and what those agents may do.

The software is free software under the GNU Affero General Public License v3 (AGPL-3.0, https://www.gnu.org/licenses/agpl-3.0.html), and the server offers this version's source code for download. TALOS is based on agentes.chat by Codari Global, LLC, and the required attribution is kept in the source code's NOTICE file and in the apps' About screens.

## 4. Accounts, workspaces and AI agents

You are responsible for the accuracy of your account information, for the security of your credentials, and for all activity under your account. A workspace's owners and admins decide who joins it, what roles people have, which agents exist and what those agents may do.

Where these Terms say a workspace owns, decides or answers for something, they mean the Customer, acting through its owners and admins.

Tell the Provider, at the contact in section 18, if you believe an account, a key or a connected computer has been compromised.

Agents act on the instructions, permissions, connectors, budgets and computers that you and your workspace give them. What an agent does within those permissions, including messages it sends, code it changes, data it reads, writes or deletes, and commands it runs on a computer, is done on your workspace's behalf, and your workspace is responsible for it.

Actions that are hard to undo become an approval request for a person before they happen, unless the workspace has set an agent not to ask or has approved that kind of action for good. Approving one is your decision: the Service shows what will be done, but you are responsible for reviewing it.

AI output can be wrong, incomplete or out of date, even when it sounds confident. Review what agents produce before relying on it, and do not use it as a substitute for professional advice (legal, medical, financial or otherwise) or as the only basis for decisions with legal or similarly significant effects on people.

## 5. Acceptable use

You agree not to use the Service, or let agents be used, to:

- break the law, infringe others' rights, or process personal data without a lawful basis
- send spam or unsolicited messages, or harass, threaten, deceive or impersonate anyone
- create or distribute malware, phishing, or content that sexualizes minors, promotes violence or is otherwise unlawful
- get around the Service's limits and safeguards, such as budgets, rate limits, approvals, permissions, or the checks on connected computers and databases
- attack the Service or others through it, including probing for vulnerabilities, overloading it, or planting instructions meant to take over other people's agents
- access a service, computer or data you are not authorized to use, or use a connected service against its own terms
- violate the usage policies of the AI model providers that run your agents

**Reporting and moderation.** To report abuse, unlawful content or an infringement of your rights, write to {{#if telemetryForced}}legal@talos.app{{else}}the contact in section 18{{/if}}. We may use automated checks for signs of abuse, review reports, remove content, pause an agent, a connector or a workspace, and suspend or close an account, with notice and a way to contest it where practicable, and we may pass information to the authorities where the law requires. When an account, a workspace or an agent is held, the Service says so and gives the contact to contest it.

## 6. Your content

The Customer keeps all rights to the content it and the workspace's people put into the Service, and to what agents produce from it.

The Customer grants the Provider the limited licence to store, process, transmit and display that content only to operate the Service, according to the Customer's instructions and these Terms. That licence ends when the content is deleted, except for backups for the period in the Privacy Policy and for legal retention obligations.

The Provider does not use workspace content to train AI models. The model providers the Customer chooses and connects process what they receive under each one's own terms, training included, and the Customer should check them (section 7).

## 7. AI models, connectors and your own accounts

Agents use the Customer's own AI accounts, contracted directly by the Customer with each provider, and consume those accounts' limits and credits.{{#if svc.platformKey}} Where the Service offers a model key of its own and a workspace has none, agents may use it, within limits the Service sets.{{/if}} The keys are encrypted and are never returned to the browser or the apps.

What agents send to a model provider, and what that provider does with it, follows the terms and privacy settings of that provider, chosen by the Customer.

Connectors (MCP servers, services through an integrator, mailboxes, databases) are connected by the Customer and follow the terms of the connected services. The Provider is not responsible for a third-party service beyond what it operates itself.

## 8. Connected computers

The Customer may connect computers to its workspace so that agents work on them. On those computers, agents act with the permissions they are given and the commands Claude Code or Codex run without asking are recorded on the computer itself, not in the app's history. The tools the Service runs for agents and the approvals appear in the audit log. Whoever connects a computer represents that they are authorized to do so, and the Customer is responsible for the use of those computers under these Terms.

## 9. Data protection

The Privacy Policy explains which personal data the Service processes and why. It also contains the Data Processing Addendum (Annex I), which is part of these Terms and applies to the workspace content the Provider processes on a Customer's behalf, without a separate signature.

## 10. Beta, plans and limits

The Service is in beta. The Provider does not promise any price, plan or quota beyond what the Service itself shows at the moment you use it.

The Service may limit what a workspace can use, for example the number of members, the storage, the files uploaded in a day or the use of any model key the Service provides. The Service shows these limits, and they may change.

If the Provider introduces paid plans, their price and terms will be shown before you accept them. Where a paid plan applies and is not paid, the workspace may be put on hold until it is settled.

Optional services may be charged by third parties for their use, outside the Provider, such as generating images and videos with credits in a media service or using live voices on the model provider. Those charges are billed by that supplier, on the Customer's account.

## 11. Intellectual property and feedback

The Service's software is free, under AGPL-3.0, and the Customer may use it, study it, modify it and redistribute it under that licence. The TALOS and Provider names, marks and visual identity are not licensed by these Terms.

If you send a suggestion, the Provider may use it with no obligation of confidentiality or payment, provided it carries none of your data.

## 12. Term, termination and deletion

These Terms last while the Service is used. A person may delete their account, and an owner may delete a workspace, at any time, in the Service's own settings. A deletion takes effect after a 7-day window in which it can still be restored, and the content is then erased as the Privacy Policy describes, except what the law requires to be kept.

The Provider may end or suspend access for a breach of these Terms, non-payment where a plan applies, or legal requirement, giving notice where possible. The Customer may ask for its content before a workspace is deleted, using the Service's own means or the contact in section 18.

## 13. Disclaimers

The Service is provided "as is", to the extent the law allows. The Provider does not warrant that the Service will be uninterrupted or error-free, nor that an AI model's output will be correct. Scheduled maintenance is announced where possible.

## 14. Limitation of liability

To the maximum extent permitted by law, the Provider is not liable for lost profits, lost opportunity or indirect damages arising from the use of the Service. The Provider's total liability, on any ground, is limited to the amount actually paid by the Customer to the Provider for the Service in the 12 months before the event, or to zero where nothing was paid, except where the law does not allow limitation, such as wilful misconduct or gross negligence.

## 15. Indemnification

The Customer indemnifies the Provider against third-party claims arising from the content it put into the Service or from its use in breach of these Terms or of the law, except what comes from the Provider's own fault.

## 16. Governing law and forum

These Terms are governed by the laws of the Federative Republic of Brazil, including Law No. 13.709/2018 (LGPD). The courts of the Provider's seat are elected for matters that cannot be resolved otherwise. Nothing in these Terms removes a consumer's right to choose their own domicile where the law so provides, nor the mandatory rights a consumer has under the law of the country where they live.

## 17. Changes to these Terms

The Provider may change these Terms. A material change is announced with reasonable notice through the Service's channels, and continuing to use the Service afterwards counts as acceptance of the new version. The date at the top says when this version changed.

## 18. Contact

Questions about these Terms, reports and requests go to the data protection officer: {{dpo}}, {{dpoEmailLink}}.{{#if telemetryForced}} Legal matters and restrictions on an account can also be sent to legal@talos.app.{{/if}}
