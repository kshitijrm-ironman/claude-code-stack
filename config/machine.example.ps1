# Per-machine overrides. Copy to config\machine.local.ps1 (gitignored) and edit.
# Must return a hashtable. Keys must match StackDefaults in scripts\_common.ps1;
# anything left out keeps the repo default.
#
#   Home Desktop : F:\ONE DRIVE NEW\OneDrive\Claude\projects
#   MSI Laptop   : D:\OneDrive\Claude\projects   (the repo default - no file needed)
#   HP OMEN      : D:\One Drive\OneDrive\Claude\projects
@{
    OneDriveTarget = 'D:\One Drive\OneDrive\Claude\projects'
}
