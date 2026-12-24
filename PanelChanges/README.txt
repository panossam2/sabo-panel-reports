PANEL CHANGES - SETUP GUIDE
===========================

What runs where
  - The app runs on one Windows PC (yours, or any office PC that stays on).
  - Every report and photo is saved in your OneDrive folder
    "SABO Panel Reports System".
  - Technicians and you open it on the phone from a web address.
OneDrive stores the files but cannot run the app, so the PC must be on and
awake. While it is off, phones keep an unfinished report but cannot send it.

Ask your IT department first: step 3 makes this app reachable from the
internet. People choose their own password, and nobody gets in before you
approve them.


1. START THE APP ON THE PC
  a. Install Node.js (the LTS version) from https://nodejs.org
  b. Unzip this folder to C:\PanelChanges. Do NOT put it inside OneDrive:
     its "private" folder holds the sign-ins.
  c. Open settings.txt and write your email in contact_email.
  d. Double-click start.bat. The window shows where reports are saved and
     a setup code. Keep the window open.
  e. In the OneDrive folder, right-click "SABO Panel Reports System"
     and choose "Always keep on this device".

2. TRY IT ON THE PC
  Open http://localhost:3000. Write your full name, choose a password and
  enter the setup code. This first account is the engineer.

3. GIVE IT A WEB ADDRESS FOR THE PHONES (Tailscale Funnel)
  a. Install Tailscale from https://tailscale.com/download and sign in.
     Only this PC needs it, not the phones.
  b. Open Command Prompt as Administrator and run:
         tailscale funnel --bg 3000
     The first time, it asks you to approve Funnel in the browser.
  c. It prints an address like https://your-pc.something.ts.net
     That is the address for all phones.
  To switch it off: tailscale funnel reset
  (Your IT department can use another secure https address instead.)

4. YOUR PHONE
  a. On the phone, open the address and add it to the home screen:
     iPhone (iOS 16.4 or newer): Safari, Share, Add to Home Screen
     Android: Chrome, menu, Add to Home screen
  b. Open it from the new icon, sign in with the same name and password as
     on the PC, then press the yellow button to allow notifications. A test notification should arrive.

5. THE TECHNICIANS
  Each one opens the address, adds it to the home screen, opens it from the
  icon and presses "Neos xristis" (new user): technician, quality
  control engineer or engineer, full name, a password and, if they want, a
  mobile number. Quality control engineers can do what technicians can; they
  cannot approve.
  You get a notification. Open "Atoma" (people, top right) and approve them.
  You confirm the role: nobody becomes an engineer without your approval.
  They sign in with their full name and password. Capitals and accents in the
  name do not matter. In "Profil" (profile, top right) each person can add a
  mobile number and a photo. Everyone sees all users in "Atoma", with photo,
  role, number and projects. Only engineers can approve or remove people.
  When someone leaves, remove them in "Atoma".
  In "Profil" everyone can also change their own password.
  After "Exodos" (sign out) the phone or PC keeps the name and password filled
  in for 30 days from when the password was typed. Then it must be typed again.
  Whoever holds that device can sign in as that person.
  Anything typed but not sent or saved is deleted from it, photos included.
  Forgotten password: technicians and quality control engineers choose a 4-digit
  PIN when they sign up, or later in "Profil". With "Xechasa ton kodiko" on the
  sign-in form they give the PIN and choose a new password. After 5 wrong tries,
  or if they forgot the PIN too, they need a temporary password from an engineer
  and then choose a new password and PIN. Their other devices are signed out.
  Temporary password: in "Atoma" press "Xechase ton kodiko" (forgot
  password) next to the name. It gives a temporary password that works once,
  then they choose a new one.


6. THE PROJECTS
  In "Erga" (projects) create each running project with its panels and the
  engineers who take part. Technicians then choose project and panel from a list.
  When a technician writes a report for a project that is not in the list, he
  types its name and the engineers get a request, on top of "Erga". "Anoigma
  ergou" fills in the new project; once it is created, the report moves into it
  and the technician is notified.
  Each panel has a code (K04813-0001), a name (10BJH81) and a technical order
  (T and 5 digits). All three can be changed later, in the project. A new code
  also goes into the panel's reports, tasks and materials. The folders are named
  by the code only; those of earlier reports keep the old one.
  "Pinakes apo archeio PDF" reads the panels from an order (code, name and the
  column "Entoli"). It works with the PDF that Soft1 makes, not with a scan.
  Each panel is saved only when you press "Apothikefsi" next to it. The file
  itself is not kept.
  Engineers see their own projects first ("Erga mou") and all the department's
  under "Synolika Erga".
  A deleted project leaves the list of projects. The reports, tasks and
  materials sent for it stay, with a small note "Diagrammeno ergo".
  A technician is added to the project by himself as soon as he sends a
  report, adds a missing material, or adds or ticks a task there.
  A technician sees his own reports and those of the projects he works on.
  Engineers see all reports. Everything here about technicians holds for
  quality control engineers too, giving them tasks included.
  "Ergasies" (tasks) and "Ylika" (materials) have two lists, by project and
  panel: waiting, and finished (done, or arrived). Each person sees only what
  they added themselves, in the tasks also what was given to them. Engineers
  see everything.
  Everyone can add tasks, give them to a technician and pass on their own to
  another. The technician gets a notification. Engineers can delete any open
  task, the others only what they added. Finished tasks stay for good,
  with who did them and when. Only engineers see them, the others for 10 minutes.
  Only the engineers ticked in a project get its notifications. Without a
  project, or if that person was removed, all engineers get them.
  A report only informs the engineer. If the technician says that the change
  needs approval, it shows "Stamatise i douleia" (work stopped) and stays under
  "Se anamoni" until an engineer approves or rejects it. When the technician
  reports a problem, or picks one of the problems in the form, it stays there
  too. The engineer and the technician write to each
  other on its page until the engineer marks it as solved. If it was not, either
  of them can open it again.
  An engineer can hand a waiting report to another engineer from the report's
  page. The other one gets the notification.

7. THE CHAT
  Everyone sees a round chat button at the bottom right. Technicians and
  quality control engineers can write only to engineers, not to each other.
  Engineers can write to everyone, and also have one chat for all engineers,
  which a new engineer joins when approved. Technicians cannot see that one.
  A personal chat is seen only by the two people in it.
  The camera button beside the message sends photos, up to 10 at a time, with
  or without text. Touch a photo to see it large.
  Messages and their photos are kept in the "private" folder on the PC, not in
  OneDrive.

UPDATING FROM AN EARLIER VERSION
  Close the app window. Copy the new files over C:\PanelChanges, EXCEPT
  settings.txt. Do not delete the "private" folder: it holds the sign-ins.
  Then double-click start.bat. Phones update when the app is opened again.
  If you used the version with one-time codes: the window shows a temporary
  password for you. Give the others one from "Atoma" when they next sign in.


WHAT YOU FIND IN ONEDRIVE
  A folder per project, in it a folder per panel, and in that a folder per
  report with the day of the photo (day, month, year), for example:
    Hotel \ K05025-0001 \ Change_K05025-0001_04122026
  Problems start with Problem_ and a second report for the same panel on the
  same day ends in _2. Each has the photos, anafora.txt (readable summary) and
  report.json (used by the app).
  The folder Users has the profile photos, one file per person.
  Everyone can delete any report he sees with the bin next to it. The app never erases
  it: its folder moves to "Diagrammenes" (Greek name). The file with the same
  name in there has a line for each: which report, who deleted it and when. To bring one back: close the app window, move
  the folder into its project and panel folder, start the app again.
  projects.json, checklist.json and materials.json hold the projects, checklist
  and missing materials.
  Do not rename, move or edit these while the app runs.

IF SOMETHING GOES WRONG
  - Forgot your own password: close the window and double-click new-code.bat
  - No notification: open "Atoma" to see who has notifications on.
  - After a PC restart: double-click start.bat again. To start it by itself,
    press Win+R, type shell:startup, and put a shortcut to start.bat there.
  - Other save location: set data_folder in settings.txt.
