package main

import "strings"

// Server is one end of an account: where to connect and how.
type Server struct {
	Host     string `json:"host"`
	Port     int    `json:"port"`
	Security string `json:"security"`           // tls, starttls or none
	Username string `json:"username,omitempty"` // empty: derived from the address
}

// Auth methods.
const (
	authPassword  = "password"
	authGoogle    = "oauth-google"
	authMicrosoft = "oauth-microsoft"
)

// Provider is a preset for a mail service: its servers, how it signs in and
// what to tell people about it. Presets were checked against each
// provider's own documentation in December 2026 (see Source and the README).
type Provider struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Monogram string `json:"monogram"`
	Color    string `json:"color"`
	Main     bool   `json:"main"` // shown in the first row of the add-account sheet

	// Supported is false for services that do not let other mail apps in
	// (no IMAP, or only through a program running on a computer).
	Supported bool        `json:"supported"`
	Why       string      `json:"why,omitempty"`     // unsupported: why
	Instead   []string    `json:"instead,omitempty"` // unsupported: what to do
	IMAP      Server      `json:"imap"`
	SMTP      Server      `json:"smtp"`
	UserForm  string      `json:"userForm"`  // IMAP user name: "email" or "localpart"
	SMTPForm  string      `json:"smtpForm"`  // SMTP user name; empty: same as UserForm
	Auth      string      `json:"auth"`      // default auth method
	OAuth     string      `json:"oauth"`     // "google" or "microsoft" when sign-in is available
	OAuthOnly bool        `json:"oauthOnly"` // passwords are refused by the service
	PassLabel string      `json:"passLabel"` // "App password" or "Password"
	Help      string      `json:"help"`
	HelpURL   string      `json:"helpUrl,omitempty"`
	PlanNote  string      `json:"planNote,omitempty"`
	SentCopy  bool        `json:"sentCopy"` // the server files sent mail itself
	Domains   []string    `json:"domains,omitempty"`
	Overrides []Overrides `json:"overrides,omitempty"`
	Source    string      `json:"source"`   // documentation the preset was checked against
	Verified  bool        `json:"verified"` // servers confirmed in the provider's own documentation
}

// Overrides changes the servers for some address domains (GMX Germany).
type Overrides struct {
	Domains []string `json:"domains"`
	IMAP    string   `json:"imap"`
	SMTP    string   `json:"smtp"`
}

func srv(host string, port int, sec string) Server {
	return Server{Host: host, Port: port, Security: sec}
}

var providers = []Provider{
	{
		ID: "gmail", Name: "Gmail", Monogram: "G", Color: "#d93025", Main: true, Supported: true,
		IMAP: srv("imap.gmail.com", 993, "tls"), SMTP: srv("smtp.gmail.com", 465, "tls"),
		UserForm: "email", Auth: authGoogle, OAuth: "google", PassLabel: "App password",
		Help:     "Sign in with Google, or use an app password: turn on 2-Step Verification for your Google Account, then create an app password and paste it here. Your normal Google password does not work in mail apps.",
		HelpURL:  "https://myaccount.google.com/apppasswords",
		SentCopy: true, Domains: []string{"gmail.com", "googlemail.com"},
		Source:   "https://developers.google.com/workspace/gmail/imap/imap-smtp", Verified: true,
	},
	{
		ID: "outlook", Name: "Outlook.com", Monogram: "O", Color: "#0f6cbd", Main: true, Supported: true,
		IMAP: srv("outlook.office365.com", 993, "tls"), SMTP: srv("smtp-mail.outlook.com", 587, "starttls"),
		UserForm: "email", Auth: authMicrosoft, OAuth: "microsoft", OAuthOnly: true, PassLabel: "App password",
		Help:     "For Outlook.com, Hotmail, Live and MSN addresses. Microsoft requires its own sign-in (OAuth) for mail apps. Also turn on IMAP in Outlook.com: Settings, Mail, Forwarding and IMAP.",
		HelpURL:  "https://support.microsoft.com/en-us/office/pop-imap-and-smtp-settings-for-outlook-com-d088b986-291d-42b8-9564-9c414e2aa040",
		SentCopy: true, Domains: []string{"outlook.com", "hotmail.com", "live.com", "msn.com", "outlook.fr", "hotmail.co.uk", "hotmail.fr", "live.ca", "live.co.uk", "live.fr"},
		Source:   "https://support.microsoft.com/en-us/office/pop-imap-and-smtp-settings-for-outlook-com-d088b986-291d-42b8-9564-9c414e2aa040", Verified: true,
	},
	{
		ID: "icloud", Name: "iCloud Mail", Monogram: "i", Color: "#3a82f7", Main: true, Supported: true,
		IMAP: srv("imap.mail.me.com", 993, "tls"), SMTP: srv("smtp.mail.me.com", 587, "starttls"),
		UserForm: "localpart", SMTPForm: "email", Auth: authPassword, PassLabel: "App-specific password",
		Help:     "Use an app-specific password: sign in at account.apple.com, open Sign-In and Security, then App-Specific Passwords. Your Apple Account password does not work here.",
		HelpURL:  "https://account.apple.com/account/manage",
		Domains:  []string{"icloud.com", "me.com", "mac.com"},
		Source:   "https://support.apple.com/en-us/102525", Verified: true,
	},
	{
		ID: "yahoo", Name: "Yahoo Mail", Monogram: "Y", Color: "#6001d2", Main: true, Supported: true,
		IMAP: srv("imap.mail.yahoo.com", 993, "tls"), SMTP: srv("smtp.mail.yahoo.com", 465, "tls"),
		UserForm: "email", Auth: authPassword, PassLabel: "App password",
		Help:     "Use an app password: sign in at login.yahoo.com, open Account security, then Generate app password. Your normal Yahoo password does not work in mail apps.",
		HelpURL:  "https://login.yahoo.com/account/security",
		Domains:  []string{"yahoo.com", "ymail.com", "rocketmail.com", "yahoo.co.uk", "yahoo.fr", "yahoo.ca", "yahoo.de"},
		Source:   "https://help.yahoo.com/kb/SLN4075.html", Verified: true,
	},
	{
		ID: "aol", Name: "AOL Mail", Monogram: "A", Color: "#3d3d3d", Main: true, Supported: true,
		IMAP: srv("imap.aol.com", 993, "tls"), SMTP: srv("smtp.aol.com", 465, "tls"),
		UserForm: "email", Auth: authPassword, PassLabel: "App password",
		Help:     "Use an app password: sign in at login.aol.com, open Account security, then Generate app password. Your normal AOL password does not work in mail apps.",
		HelpURL:  "https://login.aol.com/account/security",
		Domains:  []string{"aol.com", "aim.com", "love.com", "ygm.com", "games.com", "wow.com"},
		Source:   "https://help.aol.com/articles/how-do-i-use-other-email-applications-to-send-and-receive-my-aol-mail", Verified: false,
	},
	{
		ID: "office365", Name: "Microsoft 365 (work or school)", Monogram: "M", Color: "#c43e1c", Supported: true,
		IMAP: srv("outlook.office365.com", 993, "tls"), SMTP: srv("smtp.office365.com", 587, "starttls"),
		UserForm: "email", Auth: authMicrosoft, OAuth: "microsoft", OAuthOnly: true, PassLabel: "Password",
		Help:     "Sign in with your work or school Microsoft account. Your organization must allow IMAP and SMTP sign-in for mail apps; ask your administrator if sign-in is refused.",
		HelpURL:  "https://learn.microsoft.com/en-us/exchange/clients-and-mobile-in-exchange-online/authenticated-client-smtp-submission",
		SentCopy: true,
		Source:   "https://learn.microsoft.com/en-us/exchange/clients-and-mobile-in-exchange-online/pop3-and-imap4/pop3-and-imap4", Verified: true,
	},
	{
		ID: "gmx", Name: "GMX", Monogram: "GMX", Color: "#1c449b", Supported: true,
		IMAP: srv("imap.gmx.com", 993, "tls"), SMTP: srv("mail.gmx.com", 587, "starttls"),
		UserForm: "email", Auth: authPassword, PassLabel: "Password",
		Help:     "First allow mail apps: in GMX webmail open Settings, POP3 & IMAP, and turn on access. Then use your GMX password (or an app password if you use two-factor authentication).",
		HelpURL:  "https://support.gmx.com/pop-imap/imap/server.html",
		Domains:  []string{"gmx.com", "gmx.us", "gmx.co.uk", "gmx.fr", "gmx.es", "gmx.de", "gmx.net", "gmx.at", "gmx.ch"},
		Overrides: []Overrides{{Domains: []string{"gmx.de", "gmx.net", "gmx.at", "gmx.ch"}, IMAP: "imap.gmx.net", SMTP: "mail.gmx.net"}},
		Source:    "https://support.gmx.com/pop-imap/imap/server.html", Verified: true,
	},
	{
		ID: "mailcom", Name: "mail.com", Monogram: "m", Color: "#004788", Supported: true,
		IMAP: srv("imap.mail.com", 993, "tls"), SMTP: srv("smtp.mail.com", 587, "starttls"),
		UserForm: "email", Auth: authPassword, PassLabel: "Password",
		PlanNote: "IMAP and SMTP are mail.com Premium features only: free mail.com accounts cannot be used in mail apps.",
		Help:     "With mail.com Premium, turn on access first: in webmail open Email, Settings, POP3 & IMAP, and tick the box. mail.com turns it off again after long periods without use.",
		HelpURL:  "https://support.mail.com/pop-imap/toggle.html",
		Domains:  []string{"mail.com", "email.com", "usa.com", "consultant.com", "post.com", "myself.com"},
		Source:   "https://support.mail.com/pop-imap/imap/server.html", Verified: true,
	},
	{
		ID: "mail2world", Name: "Mail2World", Monogram: "M2W", Color: "#0b7a75", Supported: true,
		IMAP: srv("imap.mail2world.com", 993, "tls"), SMTP: srv("smtp.mail2world.com", 465, "tls"),
		UserForm: "email", Auth: authPassword, PassLabel: "Password",
		PlanNote: "Mail2World lists POP, IMAP and SMTP only on its Premium plan.",
		Help:     "Use your Mail2World address and password. Mail apps need a Premium plan.",
		HelpURL:  "https://www.mail2world.com/",
		Domains:  []string{"mail2world.com"},
		Source:   "https://www.mail2world.com/ (plans); servers confirmed by connecting, not documented", Verified: false,
	},
	{
		ID: "proton", Name: "Proton Mail", Monogram: "P", Color: "#6d4aff", Supported: false,
		Why: "Proton Mail encrypts your mailbox so that only Proton's own apps can read it. Other mail apps reach it only through Proton Mail Bridge, a program that runs on a desktop computer (paid plans only). The UC-1 cannot reach programs running on the computer it is plugged into, so it cannot use Bridge.",
		Instead: []string{
			"Keep using Proton's own apps for this address.",
			"On a paid Proton plan, set up automatic forwarding to another account you add here (this sends your mail outside Proton's encryption).",
		},
		HelpURL: "https://proton.me/support/imap-smtp-and-pop3-setup",
		Domains: []string{"proton.me", "protonmail.com", "pm.me", "protonmail.ch"},
		Source:  "https://proton.me/support/imap-smtp-and-pop3-setup", Verified: true,
	},
	{
		ID: "tuta", Name: "Tuta (Tutanota)", Monogram: "T", Color: "#850122", Supported: false,
		Why:     "Tuta does not offer IMAP, POP or SMTP on any plan, by design: it keeps mail end-to-end encrypted and only its own apps can open it. There is no bridge program either.",
		Instead: []string{"Use Tuta's own apps or webmail for this address."},
		HelpURL: "https://tuta.com/support",
		Domains: []string{"tuta.com", "tutanota.com", "tutanota.de", "tutamail.com", "tuta.io", "keemail.me"},
		Source:  "https://tuta.com/blog/desktop-clients-tutanota", Verified: true,
	},
	{
		ID: "hushmail", Name: "Hushmail", Monogram: "H", Color: "#2a6f3e", Supported: true,
		IMAP: srv("imap.hushmail.com", 993, "tls"), SMTP: srv("smtp.hushmail.com", 465, "tls"),
		UserForm: "email", Auth: authPassword, PassLabel: "Password",
		PlanNote: "IMAP needs a Hushmail plan that includes access from mail apps (POP/IMAP).",
		Help:     "Use your full Hushmail address and your Hushmail passphrase. Mail sent from mail apps is not encrypted unless the recipient also uses Hushmail.",
		HelpURL:  "https://help.hushmail.com/article/684-pop-imap-and-smtp-server-hostnames-and-ports",
		Domains:  []string{"hushmail.com", "hush.com", "hush.ai", "mac.hush.com"},
		Source:   "https://help.hushmail.com/article/684-pop-imap-and-smtp-server-hostnames-and-ports", Verified: true,
	},
	{
		ID: "mailfence", Name: "Mailfence", Monogram: "Mf", Color: "#e2611b", Supported: true,
		IMAP: srv("imap.mailfence.com", 993, "tls"), SMTP: srv("smtp.mailfence.com", 465, "tls"),
		UserForm: "localpart", Auth: authPassword, PassLabel: "Password",
		PlanNote: "IMAP and SMTP need a paid Mailfence plan (Entry or higher). Free accounts are webmail only.",
		Help:     "Use your Mailfence user name and password. Make sure IMAP and SMTP are allowed: Settings, Account, Security, Services access.",
		HelpURL:  "https://mailfence.com/en/faq.jsp",
		Domains:  []string{"mailfence.com"},
		Source:   "https://mailfence.com/en/faq.jsp", Verified: true,
	},
	{
		ID: "kolabnow", Name: "Kolab Now", Monogram: "K", Color: "#e86a1e", Supported: true,
		IMAP: srv("imap.kolabnow.com", 993, "tls"), SMTP: srv("smtp.kolabnow.com", 587, "starttls"),
		UserForm: "email", Auth: authPassword, PassLabel: "Password",
		Help:     "Use your full Kolab Now address and password, also for addresses on your own domain.",
		HelpURL:  "https://kb.kolabnow.com/documentation/generic-imap-client-setup-guide",
		Domains:  []string{"kolabnow.com", "mykolab.com", "kolab.com"},
		Source:   "https://kb.kolabnow.com/documentation/generic-imap-client-setup-guide", Verified: true,
	},
	{
		ID: "mysudo", Name: "MySudo", Monogram: "S", Color: "#3e4fd8", Supported: false,
		Why:     "MySudo email lives only inside the MySudo app: MySudo does not offer IMAP or POP, and it cannot forward mail automatically.",
		Instead: []string{"Use the MySudo app for this address. You can forward single messages from it to an account you add here."},
		HelpURL: "https://support.mysudo.com/hc/en-us/articles/360019983674",
		Domains: []string{"sudomail.com"},
		Source:  "https://support.mysudo.com/hc/en-us/articles/360019983674", Verified: true,
	},
	{
		ID: "aster", Name: "Aster Mail", Monogram: "As", Color: "#7b4fd6", Supported: false,
		Why:     "Aster Mail encrypts your mailbox end to end. Other mail apps reach it only through Aster Bridge, a program that runs on a desktop computer (Star plan and higher). The UC-1 cannot reach programs running on the computer it is plugged into, so it cannot use Bridge.",
		Instead: []string{"Use Aster's own apps for this address."},
		HelpURL: "https://astermail.org",
		Domains: []string{"astermail.org"},
		Source:  "https://astermail.org (plans and Aster Bridge)", Verified: true,
	},
	{
		ID: "fastmail", Name: "Fastmail", Monogram: "F", Color: "#0067b9", Supported: true,
		IMAP: srv("imap.fastmail.com", 993, "tls"), SMTP: srv("smtp.fastmail.com", 465, "tls"),
		UserForm: "email", Auth: authPassword, PassLabel: "App password",
		PlanNote: "Fastmail's Basic plan does not include mail apps (IMAP/SMTP).",
		Help:     "Fastmail needs an app password for every mail app: in Fastmail open Settings, Privacy & Security, Manage app passwords, and create one with IMAP and SMTP access.",
		HelpURL:  "https://www.fastmail.help/hc/en-us/articles/1500000279921",
		Domains:  []string{"fastmail.com", "fastmail.fm", "fastmail.net", "messagingengine.com"},
		Source:   "https://www.fastmail.help/hc/en-us/articles/1500000279921", Verified: true,
	},
	{
		ID: "hey", Name: "HEY", Monogram: "HEY", Color: "#5522fa", Supported: false,
		Why:     "HEY does not support IMAP or POP, so no mail app other than HEY's own can open a HEY mailbox.",
		Instead: []string{"Use HEY's own apps for this address."},
		HelpURL: "https://www.hey.com/faqs/",
		Domains: []string{"hey.com"},
		Source:  "https://www.hey.com/faqs/", Verified: true,
	},
	{
		ID: "zoho", Name: "Zoho Mail", Monogram: "Z", Color: "#e42527", Supported: true,
		IMAP: srv("imap.zoho.com", 993, "tls"), SMTP: srv("smtp.zoho.com", 465, "tls"),
		UserForm: "email", Auth: authPassword, PassLabel: "Password or app password",
		PlanNote: "Zoho no longer offers IMAP to new sign-ups on its free plan.",
		Help:     "Turn on IMAP first: Zoho Mail Settings, Mail Accounts, IMAP Access. With two-factor authentication use an app-specific password. Addresses on your own domain (paid plans) use imappro.zoho.com and smtppro.zoho.com, and accounts in other regions use zoho.eu, zoho.in or zoho.com.au: change the servers under Server settings.",
		HelpURL:  "https://www.zoho.com/mail/help/imap-access.html",
		Domains:  []string{"zoho.com", "zohomail.com", "zoho.eu", "zohomail.eu", "zoho.in", "zohomail.in"},
		Source:   "https://www.zoho.com/mail/help/imap-access.html", Verified: true,
	},
	{
		ID: "lycos", Name: "Lycos Mail", Monogram: "L", Color: "#2c2c8c", Supported: true,
		IMAP: srv("imap.lycos.com", 993, "tls"), SMTP: srv("smtp.lycos.com", 465, "tls"),
		UserForm: "email", Auth: authPassword, PassLabel: "Password",
		PlanNote: "Lycos needs a Mail Plus membership for IMAP access.",
		Help:     "Use your full Lycos address and your Lycos password.",
		HelpURL:  "https://lycos.freshdesk.com/support/solutions/articles/29000011715",
		Domains:  []string{"lycos.com"},
		Source:   "https://lycos.freshdesk.com/support/solutions/articles/29000011715", Verified: true,
	},
}

// customProvider describes an account set up by hand.
var customProvider = Provider{ID: "custom", Name: "Other mail server", Monogram: "@", Color: "#8e8e93", Supported: true, UserForm: "email", Auth: authPassword, PassLabel: "Password"}

func providerByID(id string) (Provider, bool) {
	for _, p := range providers {
		if p.ID == id {
			return p, true
		}
	}
	if id == "custom" {
		return customProvider, true
	}
	return Provider{}, false
}

// providerForAddress guesses the preset from an address's domain.
func providerForAddress(addr string) (Provider, bool) {
	at := strings.LastIndexByte(addr, '@')
	if at < 0 {
		return Provider{}, false
	}
	domain := strings.ToLower(addr[at+1:])
	for _, p := range providers {
		for _, d := range p.Domains {
			if d == domain {
				return p, true
			}
		}
	}
	return Provider{}, false
}

// serversFor returns the preset's servers for an address, applying domain
// overrides.
func (p Provider) serversFor(addr string) (imapS, smtpS Server) {
	imapS, smtpS = p.IMAP, p.SMTP
	at := strings.LastIndexByte(addr, '@')
	if at < 0 {
		return
	}
	domain := strings.ToLower(addr[at+1:])
	for _, o := range p.Overrides {
		for _, d := range o.Domains {
			if d == domain {
				imapS.Host, smtpS.Host = o.IMAP, o.SMTP
			}
		}
	}
	return
}

// userFor is the IMAP user name the preset expects for an address.
func (p Provider) userFor(addr string) string { return userForm(p.UserForm, addr) }

// smtpUserFor is the SMTP user name the preset expects for an address.
func (p Provider) smtpUserFor(addr string) string {
	if p.SMTPForm != "" {
		return userForm(p.SMTPForm, addr)
	}
	return p.userFor(addr)
}

func userForm(form, addr string) string {
	if form == "localpart" {
		if at := strings.LastIndexByte(addr, '@'); at > 0 {
			return addr[:at]
		}
	}
	return addr
}
