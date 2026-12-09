git add -A
git commit -m "That's the latest version, for now"

# Create a completely new Git history
git checkout --orphan fresh-main

git add -A
git commit -m "That's the latest version, for now"

git branch -D main
git branch -m main

git push origin main --force

echo "Published 🚀"